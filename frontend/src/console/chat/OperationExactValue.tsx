import type { JSX, ReactNode } from "react";

/** StructuredValue intentionally hides selected machine-only fields and parses
 * JSON-looking strings for result panels. Approval needs the lossless server
 * proposal instead: every stored key, array position, empty string, and null
 * is rendered without converting a string into another type. */
export default function OperationExactValue({ value }: { value: unknown }): JSX.Element {
  if (value === null) return <span className="italic text-muted-foreground">null</span>;
  if (value === undefined) return <span className="italic text-muted-foreground">undefined</span>;
  if (typeof value === "string") {
    return <span className="break-words whitespace-pre-wrap">{value === "" ? '""' : value}</span>;
  }
  if (typeof value === "number" || typeof value === "boolean") return <code>{String(value)}</code>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span>[]</span>;
    return (
      <ol className="list-decimal pl-5">
        {value.map((item, index) => <li key={index}><OperationExactValue value={item} /></li>)}
      </ol>
    );
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <span>{"{}"}</span>;
    return (
      <dl className="grid gap-1.5">
        {entries.map(([key, item]): ReactNode => (
          <div key={key} className="grid grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)] gap-2.5">
            <dt className="break-words text-muted-foreground">{key}</dt>
            <dd className="min-w-0 break-words"><OperationExactValue value={item} /></dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span>{String(value)}</span>;
}
