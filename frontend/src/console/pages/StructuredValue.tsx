/**
 * StructuredValue -- recursive typed renderer for JSON-ish values.
 * Any detail panel that used to `JSON.stringify(value, null, 2)` into a
 * blob should render `<StructuredValue value={v} />` instead. It never
 * emits a raw JSON dump: primitives render as text (bool as yes/no chip),
 * arrays of primitives as chip rows, arrays of objects as compact tables,
 * objects as key/value grids that nest with a subtle left border. Extreme
 * depth falls back to a concise field/item summary so the layout never
 * explodes on runaway payloads and never dumps raw JSON.
 *
 * Style tokens mirror DataPage's detail grid (var(--text-faint) labels,
 * var(--text-primary) values, var(--surface-sunk)/var(--border-soft) for
 * nested blocks) so it drops into existing panels without theme drift.
 */
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import type { JSX } from "react";

import { asRecord } from "../../api/parse";
import { css } from "../css";
import { StructuredData, structuredEntries, structuredFieldLabel, structuredSummary } from "../StructuredData";

const MAX_DEPTH = 4;
const MAX_TABLE_COLUMNS = 8;
const MAX_TABLE_ROWS = 40;
const CODE_LOOK_MAX = 4000;

const emDash = css("color:var(--text-faint);");
const monoBlock = css(
  "margin:0;padding:var(--space-2);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);font-family:var(--font-mono);font-size:13px;line-height:1.35;color:var(--text-primary);font-variant-numeric:tabular-nums;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;",
);
const chip = css(
  "display:inline-block;padding:1px 6px;border:1px solid var(--border-soft);border-radius:2px;font-size:13px;line-height:1.5;color:var(--text-primary);background:var(--surface-sunk);word-break:break-word;",
);
const chipRow = css("display:inline-flex;flex-wrap:wrap;gap:var(--space-1);max-width:100%;");
const boolYes = css(
  "display:inline-block;padding:0 6px;border:1px solid var(--status-ok);border-radius:2px;font-size:13px;line-height:1.5;letter-spacing:0.08em;text-transform:uppercase;color:var(--status-ok);background:transparent;",
);
const boolNo = css(
  "display:inline-block;padding:0 6px;border:1px solid var(--border-soft);border-radius:2px;font-size:13px;line-height:1.5;letter-spacing:0.08em;text-transform:uppercase;color:var(--text-faint);background:transparent;",
);
const numberStyle = css(
  "display:block;color:var(--text-primary);font-family:var(--font-mono);font-variant-numeric:tabular-nums;text-align:right;",
);
const kvGrid = css(
  "display:grid;grid-template-columns:minmax(120px,150px) 1fr;gap:var(--space-1) 10px;font-family:var(--font-sans);font-size:13px;line-height:1.35;align-content:start;min-width:0;",
);
const nestedBlock = css(
  "padding:6px var(--space-2);border-left:1px solid var(--border-soft);background:color-mix(in srgb,var(--surface-sunk) 60%,transparent);border-radius:0 2px 2px 0;min-width:0;",
);
const kvLabel = css("color:var(--text-faint);font-size:12px;letter-spacing:0.04em;word-break:break-word;");
const kvVal = css("color:var(--text-primary);word-break:break-word;min-width:0;");

// Union of keys across object rows. The renderer applies the column cap after
// collecting the keys so its notice can report exactly what was omitted.
function unionKeys(rows: Record<string, unknown>[]): string[] {
  const seen: Record<string, true> = {};
  const order: string[] = [];
  for (const row of rows) {
    for (const [key] of structuredEntries(row)) {
      if (seen[key]) continue;
      seen[key] = true;
      order.push(key);
    }
  }
  return order;
}

export function StructuredValue({
  value,
  depth = 0,
}: {
  value: unknown;
  depth?: number;
}): JSX.Element {
  if (value === null || value === undefined || value === "") {
    return <span style={emDash} title="No value">{"\u2014"}</span>;
  }

  if (typeof value === "boolean") {
    return <span style={value ? boolYes : boolNo}>{value ? "yes" : "no"}</span>;
  }

  if (typeof value === "number") {
    return <span style={numberStyle}>{Number.isFinite(value) ? String(value) : "\u2014"}</span>;
  }

  if (typeof value === "string") {
    const head = value.trimStart();
    if (head.startsWith("{") || head.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (asRecord(parsed) !== null || Array.isArray(parsed)) {
          if (depth >= MAX_DEPTH) return <span style={emDash}>{structuredSummary(parsed)}</span>;
          return <StructuredData value={parsed} label="Structured value" depth={depth} />;
        }
      } catch {
        // Malformed JSON-like evidence remains readable source text, not a code dump.
      }
      if (depth >= MAX_DEPTH) return <span style={emDash}>Structured text</span>;
      return <span>{value}</span>;
    }
    if (value.length > CODE_LOOK_MAX || value.indexOf("\n") !== -1) return <pre style={monoBlock}>{value}</pre>;
    return <span>{value}</span>;
  }

  if (depth >= MAX_DEPTH) {
    return <span style={emDash} title="Additional detail is available">{structuredSummary(value)}</span>;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return <span style={emDash}>{"\u2014"}</span>;
    const allPrim = value.every((x) => x === null || typeof x !== "object");
    if (allPrim) {
      return (
        <span style={chipRow}>
          {value.map((x, i) => (
            <span key={i} style={chip}>
              {x === null || x === undefined || x === "" ? "\u2014" : String(x)}
            </span>
          ))}
        </span>
      );
    }
    const rows: Record<string, unknown>[] = [];
    let nonObject = 0;
    for (const x of value) {
      const rec = asRecord(x);
      if (rec) rows.push(rec);
      else nonObject += 1;
    }
    if (rows.length === 0) {
      return <StructuredData value={value} label="Structured list" depth={depth + 1} />;
    }
    const visibleRows = rows.map((row) => Object.fromEntries(structuredEntries(row)));
    const allCols = unionKeys(visibleRows);
    const cols = allCols.slice(0, MAX_TABLE_COLUMNS);
    const shown = visibleRows.slice(0, MAX_TABLE_ROWS);
    const omittedRows = visibleRows.length - shown.length;
    const omittedColumns = allCols.length - cols.length;
    const numericCols = new Set(cols.filter((c) => visibleRows.some((row) => typeof row[c] === "number")));
    if (cols.length === 0) return <span style={emDash}>{"\u2014"}</span>;
    const notices = [
      `Showing ${shown.length} of ${rows.length} object rows and ${cols.length} of ${allCols.length} columns.`,
      omittedRows > 0 ? `${omittedRows} object row${omittedRows === 1 ? "" : "s"} omitted by the row limit.` : "",
      omittedColumns > 0 ? `${omittedColumns} column${omittedColumns === 1 ? "" : "s"} omitted by the column limit.` : "",
      nonObject > 0 ? `${nonObject} non-object item${nonObject === 1 ? "" : "s"} omitted from the table.` : "",
    ].filter(Boolean).join(" ");
    return (
      <TableContainer
        title="Structured records"
        description={notices}
        role="region"
        aria-label="Structured records"
        tabIndex={0}
        style={{ maxWidth: "100%", minWidth: 0, overflowX: "auto" }}
      >
        <Table size="sm" useStaticWidth>
          <TableHead>
            <TableRow>
              {cols.map((c) => (
                <TableHeader key={c} scope="col" style={{ textAlign: numericCols.has(c) ? "right" : "left" }}>
                  {structuredFieldLabel(c)}
                </TableHeader>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map((row, i) => (
              <TableRow key={i}>
                {cols.map((c) => (
                  <TableCell
                    key={c}
                    style={{
                      maxWidth: 280,
                      overflowWrap: "anywhere",
                      textAlign: numericCols.has(c) ? "right" : "left",
                      verticalAlign: "top",
                    }}
                  >
                    <StructuredValue value={row[c]} depth={depth + 1} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    );
  }

  // Plain object: recurse into a key/value grid. Nested levels get a subtle
  // left-border block so hierarchy is visible without heavy chrome.
  const entries = structuredEntries(asRecord(value) ?? {});
  if (entries.length === 0) return <span style={emDash}>{"\u2014"}</span>;
  const inner = (
    <div style={kvGrid}>
      {entries.map(([k, v]) => (
        <span key={k} style={{ display: "contents" }}>
          <span style={kvLabel}>{structuredFieldLabel(k)}</span>
          <span style={kvVal}>
            <StructuredValue value={v} depth={depth + 1} />
          </span>
        </span>
      ))}
    </div>
  );
  if (depth === 0) return inner;
  return <div style={nestedBlock}>{inner}</div>;
}

export default StructuredValue;
