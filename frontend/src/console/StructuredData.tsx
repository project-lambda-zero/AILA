import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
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

function MissingValue({ children = "—" }: { children?: string }): JSX.Element {
  return <span className="text-muted-foreground" title="No value">{children}</span>;
}

function Scalar({ value, detail }: { value: unknown; detail: boolean }): JSX.Element {
  if (value === null || value === undefined || value === "") return <MissingValue />;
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
    if (detail && (value.length > CODE_LOOK_MAX || value.includes("\n"))) {
      return (
        <pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-2 font-mono text-[13px] leading-snug text-foreground tabular-nums">
          {value}
        </pre>
      );
    }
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

interface StructuredDataProps {
  value: unknown;
  label?: string;
  depth?: number;
  /** Detail panels retain their denser chips, row/column notices, and depth cap. */
  detail?: boolean;
}

export function StructuredData({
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
      try {
        const parsed: unknown = JSON.parse(value);
        if (asRecord(parsed) !== null || Array.isArray(parsed)) renderedValue = parsed;
      } catch {
        // Malformed JSON-like evidence remains readable source text.
      }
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
    if (renderedValue.length === 0) return <MissingValue />;

    if (detail && renderedValue.every((item) => item === null || typeof item !== "object")) {
      return (
        <span className="inline-flex max-w-full flex-wrap gap-1" aria-label={label}>
          {renderedValue.map((item, index) => (
            <Badge key={index} variant="outline" className="h-auto whitespace-normal break-words bg-muted/30 font-normal">
              {item === null || item === undefined || item === "" ? "—" : String(item)}
            </Badge>
          ))}
        </span>
      );
    }

    const sourceRows = detail ? renderedValue : renderedValue.slice(0, MAX_ITEMS);
    const sourceRecords = sourceRows.map(asRecord);
    const objectRows = detail
      ? sourceRecords.filter((item): item is Record<string, unknown> => item !== null)
      : sourceRecords;
    const nonObjectItems = detail ? renderedValue.length - objectRows.length : 0;
    if (objectRows.length > 0 && (detail || objectRows.length === sourceRows.length)) {
      const visibleRecords = objectRows.map((item) => Object.fromEntries(structuredEntries(item ?? {})));
      const allColumns = unionKeys(visibleRecords);
      const maxColumns = detail ? DETAIL_MAX_TABLE_COLUMNS : MAX_TABLE_COLUMNS;
      const maxRows = detail ? DETAIL_MAX_TABLE_ROWS : MAX_ITEMS;
      const columns = allColumns.slice(0, maxColumns);
      if (columns.length === 0) return <MissingValue />;
      const shown = visibleRecords.slice(0, maxRows);
      const numericColumns = new Set(columns.filter((key) => visibleRecords.some((item) => {
        const cell = item[key];
        return typeof cell === "number" || typeof cell === "bigint";
      })));
      const tableLabel = detail ? "Structured records" : label;
      const table = (
        <Table aria-label={tableLabel} className="bg-card text-[13px] text-card-foreground">
          {!detail && renderedValue.length > maxRows ? <TableCaption>{maxRows} / {renderedValue.length}</TableCaption> : null}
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
      if (!detail) return <div className="max-w-full min-w-0 overflow-auto rounded-md border border-border bg-card">{table}</div>;

      const omittedRows = visibleRecords.length - shown.length;
      const omittedColumns = allColumns.length - columns.length;
      const notices = [
        `Showing ${shown.length} of ${objectRows.length} object rows and ${columns.length} of ${allColumns.length} columns.`,
        omittedRows > 0 ? `${omittedRows} object row${omittedRows === 1 ? "" : "s"} omitted by the row limit.` : "",
        omittedColumns > 0 ? `${omittedColumns} column${omittedColumns === 1 ? "" : "s"} omitted by the column limit.` : "",
        nonObjectItems > 0 ? `${nonObjectItems} non-object item${nonObjectItems === 1 ? "" : "s"} omitted from the table.` : "",
      ].filter(Boolean).join(" ");
      return (
        <div
          role="region"
          aria-label={tableLabel}
          tabIndex={0}
          className="max-w-full min-w-0 overflow-x-auto rounded-md border border-border bg-card"
        >
          <p className="m-0 border-b border-border px-3 py-2 text-xs leading-relaxed text-muted-foreground">{notices}</p>
          {table}
        </div>
      );
    }

    if (detail && objectRows.length > 0) return <MissingValue />;
    const listDepth = detail ? depth + 1 : depth;
    const rows = renderedValue.slice(0, MAX_ITEMS);
    return (
      <ol aria-label={detail ? "Structured list" : label} className="m-0 flex flex-col gap-1.5 pl-5">
        {rows.map((item, index) => (
          <li key={index}>
            <StructuredData
              value={item}
              label={detail ? `Structured list item ${index + 1}` : `${label} item ${index + 1}`}
              depth={listDepth + 1}
              detail={false}
            />
          </li>
        ))}
        {renderedValue.length > MAX_ITEMS ? <li className="text-muted-foreground">{renderedValue.length - MAX_ITEMS} more</li> : null}
      </ol>
    );
  }

  const allEntries = structuredEntries(record ?? {});
  const entries = detail ? allEntries : allEntries.slice(0, MAX_FIELDS);
  if (entries.length === 0) return <MissingValue />;
  return (
    <dl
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
      {!detail && allEntries.length > MAX_FIELDS ? (
        <div className="contents"><dt className="text-muted-foreground">…</dt><dd className="m-0 text-foreground">{allEntries.length - MAX_FIELDS} more</dd></div>
      ) : null}
    </dl>
  );
}
