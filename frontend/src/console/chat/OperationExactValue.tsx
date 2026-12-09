import type { JSX, ReactNode } from "react";

/** StructuredValue intentionally hides selected machine-only fields and parses
 * JSON-looking strings for result panels. Approval needs the lossless server
 * proposal instead: every stored key, array position, empty string, and null
 * is rendered without converting a string into another type. */
export default function OperationExactValue({ value }: { value: unknown }): JSX.Element {
  if (value === null) return <span className="operation-exact-null">null</span>;
  if (value === undefined) return <span className="operation-exact-null">undefined</span>;
  if (typeof value === "string") return <span className="operation-exact-string">{value === "" ? '""' : value}</span>;
  if (typeof value === "number" || typeof value === "boolean") return <code>{String(value)}</code>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span>[]</span>;
    return (
      <ol className="operation-exact-array">
        {value.map((item, index) => <li key={index}><OperationExactValue value={item} /></li>)}
      </ol>
    );
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <span>{"{}"}</span>;
    return (
      <dl className="operation-exact-object">
        {entries.map(([key, item]): ReactNode => (
          <div key={key}>
            <dt>{key}</dt>
            <dd><OperationExactValue value={item} /></dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span>{String(value)}</span>;
}
