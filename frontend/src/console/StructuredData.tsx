import type { JSX } from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@carbon/react";

import { asRecord } from "../api/parse";
import { css } from "./css";
import "./pages/data/CarbonTable.css";

const listCss = css("display:grid;grid-template-columns:minmax(110px,max-content) minmax(0,1fr);gap:5px var(--space-3);margin:0;font-family:var(--font-sans);font-size:13px;line-height:1.35;");
const keyCss = css("color:var(--text-muted);overflow-wrap:anywhere;");
const valueCss = css("margin:0;min-width:0;color:var(--text-primary);overflow-wrap:anywhere;");
const nestedCss = css("padding-left:var(--space-2);border-left:1px solid var(--border-soft);");
const textCss = css("white-space:pre-wrap;");
const numberCss = css("display:block;font-family:var(--font-mono);font-variant-numeric:tabular-nums;text-align:right;");

const MAX_DEPTH = 8;
const MAX_ITEMS = 50;
const MAX_FIELDS = 100;
const MAX_TABLE_COLUMNS = 12;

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

function Scalar({ value }: { value: unknown }): JSX.Element {
  if (value === null || value === undefined || value === "") return <span style={keyCss}>—</span>;
  if (typeof value === "boolean") return <span>{value ? "Yes" : "No"}</span>;
  if (typeof value === "string") return <span style={textCss}>{value}</span>;
  if (typeof value === "number" || typeof value === "bigint") {
    return <span style={numberCss}>{String(value)}</span>;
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

export function StructuredData({ value, label = "Structured data", depth = 0 }: {
  value: unknown;
  label?: string;
  depth?: number;
}): JSX.Element {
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
    if (depth >= MAX_DEPTH && jsonContainer) return <span style={keyCss}>Structured text</span>;
    return <Scalar value={renderedValue} />;
  }
  if (depth >= MAX_DEPTH) return <span style={keyCss}>{structuredSummary(renderedValue)}</span>;

  if (Array.isArray(renderedValue)) {
    if (renderedValue.length === 0) return <span style={keyCss}>—</span>;
    const rows = renderedValue.slice(0, MAX_ITEMS);
    const records = rows.map(asRecord);
    if (records.every((item) => item !== null)) {
      const visibleRecords = records.map((item) => Object.fromEntries(structuredEntries(item ?? {})));
      const columns = [...new Set(visibleRecords.flatMap((item) => Object.keys(item)))].slice(0, MAX_TABLE_COLUMNS);
      if (columns.length === 0) return <span style={keyCss}>—</span>;
      const numericColumns = new Set(columns.filter((key) => visibleRecords.some((item) => {
        const cell = item[key];
        return typeof cell === "number" || typeof cell === "bigint";
      })));
      return (
        <div className="structured-data-table-wrap">
          <Table aria-label={label} className="structured-data-table" size="sm">
            {renderedValue.length > MAX_ITEMS ? <caption className="structured-data-table-caption">{MAX_ITEMS} / {renderedValue.length}</caption> : null}
            <TableHead>
              <TableRow>
                {columns.map((key) => (
                  <TableHeader
                    key={key}
                    scope="col"
                    className={numericColumns.has(key) ? "data-carbon-numeric-header" : undefined}
                    style={{ textAlign: numericColumns.has(key) ? "right" : "left" }}
                  >
                    {structuredFieldLabel(key)}
                  </TableHeader>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {visibleRecords.map((item, index) => (
                <TableRow key={index}>
                  {columns.map((key) => (
                    <TableCell
                      key={key}
                      className="data-carbon-table-cell"
                      data-numeric={numericColumns.has(key) || undefined}
                      style={{ textAlign: numericColumns.has(key) ? "right" : "left" }}
                    >
                      <StructuredData value={item[key]} label={`${label} ${structuredFieldLabel(key).toLocaleLowerCase()}`} depth={depth + 1} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      );
    }
    return (
      <ol aria-label={label} style={css("display:flex;flex-direction:column;gap:6px;margin:0;padding-left:var(--space-5);")}>
        {rows.map((item, index) => (
          <li key={index}><StructuredData value={item} label={`${label} item ${index + 1}`} depth={depth + 1} /></li>
        ))}
        {renderedValue.length > MAX_ITEMS ? <li style={keyCss}>{renderedValue.length - MAX_ITEMS} more</li> : null}
      </ol>
    );
  }

  const allEntries = structuredEntries(record ?? {});
  const entries = allEntries.slice(0, MAX_FIELDS);
  if (entries.length === 0) return <span style={keyCss}>—</span>;
  return (
    <dl aria-label={label} style={listCss}>
      {entries.map(([key, item]) => {
        const nested = asRecord(item) !== null || Array.isArray(item);
        return (
          <div key={key} style={{ display: "contents" }}>
            <dt style={keyCss}>{structuredFieldLabel(key)}</dt>
            <dd style={{ ...valueCss, ...(nested ? nestedCss : {}) }}>
              <StructuredData value={item} label={`${label} ${structuredFieldLabel(key).toLocaleLowerCase()}`} depth={depth + 1} />
            </dd>
          </div>
        );
      })}
      {allEntries.length > MAX_FIELDS ? <div style={{ display: "contents" }}><dt style={keyCss}>…</dt><dd style={valueCss}>{allEntries.length - MAX_FIELDS} more</dd></div> : null}
    </dl>
  );
}
