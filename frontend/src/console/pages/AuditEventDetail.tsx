import type { ReactNode } from "react";

import { StructuredData } from "../StructuredData";
import { displayAuditActor, formatTimestamp, humanizeAction, StatusBadge } from "./badges";

/** Audit action summary followed by structured detail fields. */

export function AuditEventDetail({
  value,
  row,
}: {
  value: unknown;
  row: Record<string, unknown>;
}): ReactNode {
  const actor = displayAuditActor(row);
  const action = humanizeAction(row["action"]) || "acted";
  const target = String(row["target"] ?? "").trim() || "(no target)";
  const status = String(row["status"] ?? "").trim() || "unknown";
  const rawWhen = row["created_at"];
  const when = typeof rawWhen === "string" || typeof rawWhen === "number" ? formatTimestamp(rawWhen) : "";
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
