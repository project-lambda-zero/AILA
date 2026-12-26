/** Structured, human-first rendering for JSON-shaped values. Raw JSON remains
 * available as an explicit secondary disclosure, never as the default view. */
import { useId, useState } from "react";
import type { JSX } from "react";

import { asRecord } from "../../api/parse";
import { CopyButton } from "./PromptViewer";

const MAX_DEPTH = 4;
const MAX_ITEMS = 40;
const MAX_TABLE_COLUMNS = 8;
const MAX_INLINE_TEXT = 4000;

function humanLabel(key: string): string {
  const label = key.replace(/[_-]+/g, " ").trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Field";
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
  const [open, setOpen] = useState(false);
  const raw = open ? formatRaw(value) : "";
  return (
    <details className="ui-value-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Raw JSON</summary>
      {open ? (
        <div className="ui-value-raw">
          <div className="ui-value-raw__actions">
            <CopyButton text={raw} label="Copy JSON" />
          </div>
          <pre><code>{raw}</code></pre>
        </div>
      ) : null}
    </details>
  );
}

function LongText({ value }: { value: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const capped = value.length > MAX_INLINE_TEXT;
  const shown = capped && !expanded ? `${value.slice(0, MAX_INLINE_TEXT)}…` : value;
  return (
    <div className="ui-value-longtext">
      <div className="ui-value-prose" id={textId}>{shown}</div>
      {capped ? (
        <button
          className="ui-button ui-button--quiet"
          type="button"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show full text"}
        </button>
      ) : null}
    </div>
  );
}

function PrimitiveList({ values, depth }: { values: unknown[]; depth: number }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const shown = expanded ? values : values.slice(0, MAX_ITEMS);
  return (
    <div className="ui-value-collection">
      <ul className="ui-value-chips" id={listId}>
        {shown.map((item, index) => (
          <li key={index}><ValueView value={item} depth={depth + 1} /></li>
        ))}
      </ul>
      {values.length > MAX_ITEMS ? (
        <button
          className="ui-button ui-button--quiet"
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer items" : `Show all ${values.length} items`}
        </button>
      ) : null}
    </div>
  );
}

function NestedList({ values, depth }: { values: unknown[]; depth: number }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const shown = expanded ? values : values.slice(0, MAX_ITEMS);
  return (
    <div className="ui-value-collection">
      <ol className="ui-value-list" id={listId}>
        {shown.map((item, index) => (
          <li key={index}><ValueView value={item} depth={depth + 1} /></li>
        ))}
      </ol>
      {values.length > MAX_ITEMS ? (
        <button
          className="ui-button ui-button--quiet"
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer items" : `Show all ${values.length} items`}
        </button>
      ) : null}
    </div>
  );
}

function unionKeys(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

function RecordTable({ rows, depth }: { rows: Record<string, unknown>[]; depth: number }): JSX.Element {
  const [allRows, setAllRows] = useState(false);
  const [allColumns, setAllColumns] = useState(false);
  const tableId = useId();
  const shownRows = allRows ? rows : rows.slice(0, MAX_ITEMS);
  const availableKeys = unionKeys(shownRows);
  const columns = allColumns ? availableKeys : availableKeys.slice(0, MAX_TABLE_COLUMNS);

  if (columns.length === 0) return <NestedList values={rows} depth={depth} />;

  return (
    <div className="ui-value-table">
      <div
        className="ui-value-table__region"
        role="region"
        aria-label={`Structured items, ${rows.length} ${rows.length === 1 ? "row" : "rows"}`}
        tabIndex={0}
      >
        <table id={tableId}>
          <caption>
            {rows.length} {rows.length === 1 ? "row" : "rows"}
            {!allRows && rows.length > shownRows.length ? `; showing the first ${shownRows.length}` : ""}
          </caption>
          <thead>
            <tr>{columns.map((column) => <th key={column} scope="col">{humanLabel(column)}</th>)}</tr>
          </thead>
          <tbody>
            {shownRows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, columnIndex) => {
                  const content = <ValueView value={row[column]} depth={depth + 1} />;
                  return columnIndex === 0 ? (
                    <th key={column} scope="row">{content}</th>
                  ) : (
                    <td key={column}>{content}</td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > MAX_ITEMS || availableKeys.length > MAX_TABLE_COLUMNS ? (
        <div className="ui-value-table__actions">
          {rows.length > MAX_ITEMS ? (
            <button
              className="ui-button ui-button--quiet"
              type="button"
              aria-expanded={allRows}
              aria-controls={tableId}
              onClick={() => setAllRows((current) => !current)}
            >
              {allRows ? "Show fewer rows" : `Show all ${rows.length} rows`}
            </button>
          ) : null}
          {availableKeys.length > MAX_TABLE_COLUMNS ? (
            <button
              className="ui-button ui-button--quiet"
              type="button"
              aria-expanded={allColumns}
              aria-controls={tableId}
              onClick={() => setAllColumns((current) => !current)}
            >
              {allColumns ? "Show fewer fields" : `Show all ${availableKeys.length} fields`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ObjectFields({ value, depth }: { value: Record<string, unknown>; depth: number }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const fieldsId = useId();
  const entries = Object.entries(value);
  const shown = expanded ? entries : entries.slice(0, MAX_ITEMS);
  return (
    <div className="ui-value-collection">
      <dl className="ui-value-fields" id={fieldsId}>
        {shown.map(([key, nested]) => (
          <div className="ui-value-field" key={key}>
            <dt>{humanLabel(key)}</dt>
            <dd><ValueView value={nested} depth={depth + 1} /></dd>
          </div>
        ))}
      </dl>
      {entries.length > MAX_ITEMS ? (
        <button
          className="ui-button ui-button--quiet"
          type="button"
          aria-expanded={expanded}
          aria-controls={fieldsId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer fields" : `Show all ${entries.length} fields`}
        </button>
      ) : null}
    </div>
  );
}

function DeepValue({ value, depth }: { value: unknown; depth: number }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details className="ui-value-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Show full value</summary>
      {open ? <div className="ui-value-deep"><ValueView value={value} depth={depth} /></div> : null}
    </details>
  );
}

function ValueView({ value, depth }: { value: unknown; depth: number }): JSX.Element {
  if (value === null || value === undefined) return <span className="ui-value-empty">Not provided</span>;
  if (value === "") return <span className="ui-value-empty">Empty text</span>;
  if (typeof value === "boolean") {
    return <span className="ui-value-bool" data-value={value ? "true" : "false"}>{value ? "Yes" : "No"}</span>;
  }
  if (typeof value === "number") return <span className="ui-value-number">{String(value)}</span>;
  if (typeof value === "string") {
    return value.length > MAX_INLINE_TEXT || /[\r\n]/.test(value)
      ? <LongText value={value} />
      : <span className="ui-value-text">{value}</span>;
  }
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") {
    return <span className="ui-value-text">{String(value)}</span>;
  }
  if (depth >= MAX_DEPTH) return <DeepValue value={value} depth={0} />;

  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="ui-value-empty">No items</span>;
    if (value.every((item) => item === null || typeof item !== "object")) {
      return <PrimitiveList values={value} depth={depth} />;
    }
    const records = value.map((item) => asRecord(item));
    if (records.every((item): item is Record<string, unknown> => item !== null)) {
      return <RecordTable rows={records} depth={depth} />;
    }
    return <NestedList values={value} depth={depth} />;
  }

  const record = asRecord(value);
  if (!record || Object.keys(record).length === 0) return <span className="ui-value-empty">No fields</span>;
  return <div className={depth > 0 ? "ui-value-nested" : undefined}><ObjectFields value={record} depth={depth} /></div>;
}

export function StructuredValue({ value, depth = 0 }: { value: unknown; depth?: number }): JSX.Element {
  const structured = Array.isArray(value) || asRecord(value) !== null;
  return (
    <div className="ui-structured-value">
      <ValueView value={value} depth={depth} />
      {structured && depth === 0 ? <RawJsonDisclosure value={value} /> : null}
    </div>
  );
}

export default StructuredValue;
