import type { ReactNode } from "react";

import { StructuredData } from "../StructuredData";
import { StatusBadge } from "./badges";

/** Audit action summary followed by structured detail fields. */

/** Parse an ISO timestamp to the local wall-clock string; fall back to the
 * raw string on an unparseable value rather than printing "Invalid Date". */
function fmtWhen(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (!s) return "";
  const t = Date.parse(s);
  return Number.isNaN(t) ? s : new Date(t).toLocaleString();
}

export function AuditEventDetail({
  value,
  row,
}: {
  value: unknown;
  row: Record<string, unknown>;
}): ReactNode {
  const actor = String(row["user_id"] ?? "").trim() || "system";
  const action = String(row["action"] ?? "").trim() || "acted";
  const target = String(row["target"] ?? "").trim() || "(no target)";
  const status = String(row["status"] ?? "").trim() || "unknown";
  const when = fmtWhen(row["created_at"]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="m-0 break-words leading-relaxed text-foreground">
        <strong>{actor}</strong> {action} <strong>{target}</strong>
        {when ? ` at ${when}` : ""}
        {" → "}
        <StatusBadge value={status} />
      </p>
      <StructuredData label="Audit detail" value={value} />
    </div>
  );
}
