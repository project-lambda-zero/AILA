import type { JSX } from "react";

import { asRecord } from "../../api/parse";
import { StructuredValue } from "./StructuredValue";

function detailValue(value: unknown): unknown {
  if (typeof value !== "string" || !/^[\s]*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function isEmptyDetail(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  const record = asRecord(value);
  return record !== null && Object.keys(record).length === 0;
}

/** Human summary first, structured evidence second, raw JSON only through the
 * StructuredValue disclosure. */
export function AuditEventDetail({
  value,
  row,
}: {
  value: unknown;
  row: Record<string, unknown>;
}): JSX.Element {
  const actor = String(row["user_id"] ?? "").trim() || "System";
  const action = String(row["action"] ?? "").trim() || "acted";
  const target = String(row["target"] ?? "").trim() || "no target";
  const status = String(row["status"] ?? "").trim() || "unknown";
  const rawWhen = String(row["created_at"] ?? "");
  const timestamp = rawWhen ? Date.parse(rawWhen) : Number.NaN;
  const when = Number.isNaN(timestamp) ? rawWhen : new Date(timestamp).toLocaleString();
  const details = detailValue(value);

  return (
    <section className="ui-audit-event" aria-label="Audit event">
      <p className="ui-audit-event__summary">
        <strong>{actor}</strong> {action} <strong>{target}</strong>
        {when ? (
          <>
            {" at "}
            <time dateTime={Number.isNaN(timestamp) ? undefined : new Date(timestamp).toISOString()}>{when}</time>
          </>
        ) : null}
        . <span>Status: <strong>{status}</strong></span>
      </p>
      {isEmptyDetail(details) ? (
        <p className="ui-audit-event__empty">No detail payload.</p>
      ) : (
        <div className="ui-audit-event__details">
          <h3>Event details</h3>
          <StructuredValue value={details} />
        </div>
      )}
    </section>
  );
}
