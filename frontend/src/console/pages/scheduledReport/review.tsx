/** Step 5 (review) and the post-create confirmation panel for the
 * scheduled-report wizard. */

import type { ChangeEvent, JSX } from "react";

import type { ScheduledReportKind, ScheduledReportRow } from "../../../api/scheduledReports";
import { css } from "../../css";
import { helpText } from "../../wizards";
import { formatFireTime, humanizeCron } from "../cronPreview";
import { kvObjectFromRows } from "./fields";
import type { KVRow } from "./fields";

/** Step 5: the review grid the operator confirms before submit. */
export function ReportReview({
  name,
  selectedKind,
  typedOptions,
  kvRows,
  recipients,
  cronExpr,
  cronRuns,
  isActive,
  onToggleActive,
}: {
  name: string;
  selectedKind: ScheduledReportKind | null;
  typedOptions: Record<string, string | boolean>;
  kvRows: KVRow[];
  recipients: string[];
  cronExpr: string;
  cronRuns: Date[];
  isActive: boolean;
  onToggleActive: (active: boolean) => void;
}): JSX.Element {
  const humanCron = cronExpr ? humanizeCron(cronExpr) : "\u2014";
  const optionLines: Array<[string, string]> =
    selectedKind && selectedKind.config_schema.length > 0
      ? Object.entries(typedOptions).map(([k, v]) => [k, String(v)] as [string, string])
      : Object.entries(kvObjectFromRows(kvRows)).map(([k, v]) => [k, String(v)] as [string, string]);
  return (
    <div style={css("display:flex;flex-direction:column;gap:var(--space-3);")}>
      <p style={helpText}>
        {"review the report below; step 5 submits `POST /scheduled-reports`. the server re-validates the cron and stores the recipient + config payloads as serialized JSON."}
      </p>
      <div
        style={css(
          "padding:calc(var(--space-1) * 2.5) var(--space-3);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);display:grid;grid-template-columns:140px 1fr;gap:calc(var(--space-1) * 1.5) var(--space-3);font-size:13px;",
        )}
      >
        <span style={css("color:var(--text-faint);font-size:12px;")}>name</span>
        <span style={css("color:var(--text-primary);")}>{name}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>report kind</span>
        <span style={css("color:var(--text-primary);")}>
          {selectedKind ? (
            <>
              {selectedKind.name}{" "}
              <span style={css("color:var(--text-faint);font-family:var(--font-mono);font-size:12px;")}>{selectedKind.report_type}</span>
            </>
          ) : (
            "\u2014"
          )}
        </span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>options</span>
        <span style={css("color:var(--text-primary);display:flex;flex-direction:column;gap:calc(var(--space-1) / 2);font-family:var(--font-mono);font-size:13px;")}>
          {optionLines.length > 0
            ? optionLines.map(([k, v]) => <span key={k}>{`${k} = ${v}`}</span>)
            : <span style={css("color:var(--text-faint);font-family:var(--font-mono);")}>{"(none)"}</span>}
        </span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>recipients</span>
        <span style={css("color:var(--text-primary);display:flex;flex-wrap:wrap;gap:var(--space-1);")}>
          {recipients.map((r) => (
            <span
              key={r}
              style={css(
                "display:inline-block;padding:calc(var(--space-1) / 4) calc(var(--space-1) * 1.5);border:1px solid var(--border-soft);border-radius:2px;font-size:12px;line-height:1.5;color:var(--text-primary);background:var(--surface-sunk);word-break:break-word;",
              )}
            >
              {r}
            </span>
          ))}
        </span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>cron</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{cronExpr || "\u2014"}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>plain english</span>
        <span style={css("color:var(--text-primary);")}>{humanCron}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>next runs</span>
        <span style={css("color:var(--text-primary);display:flex;flex-direction:column;gap:calc(var(--space-1) / 2);")}>
          {cronRuns.length > 0
            ? cronRuns.map((d) => <span key={d.toISOString()}>{formatFireTime(d)}</span>)
            : <span style={css("color:var(--status-warn);")}>{"no fire time in the next 370 days"}</span>}
        </span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>active</span>
        <label style={css("display:flex;align-items:center;gap:calc(var(--space-1) * 1.75);min-height:var(--control-h);font-size:13px;color:var(--text-muted);cursor:pointer;")}>
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e: ChangeEvent<HTMLInputElement>): void => onToggleActive(e.target.checked)}
          />
          {isActive ? "yes -- the scheduler will pick this up on its next tick" : "no -- created but paused"}
        </label>
      </div>
    </div>
  );
}

/** Post-submit confirmation panel: the created report's server-side fields. */
export function CreatedPanel({ created, recipients }: { created: ScheduledReportRow; recipients: string[] }): JSX.Element {
  return (
    <div
      style={css(
        "display:flex;flex-direction:column;gap:var(--space-3);padding:calc(var(--space-1) * 3.5);border:1px solid var(--status-ok);border-radius:3px;background:color-mix(in srgb,var(--status-ok) 8%,transparent);",
      )}
    >
      <div style={css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--status-ok);")}>
        {"report created"}
      </div>
      <div style={css("display:grid;grid-template-columns:130px 1fr;gap:calc(var(--space-1) * 1.25) var(--space-3);font-size:13px;")}>
        <span style={css("color:var(--text-faint);font-size:12px;")}>id</span>
        <span style={css("color:var(--text-primary);word-break:break-all;")}>{String(created.id)}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>name</span>
        <span style={css("color:var(--text-primary);")}>{created.name}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>report type</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{created.report_type}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>cron</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{created.cron_expression}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>plain english</span>
        <span style={css("color:var(--text-primary);")}>{humanizeCron(created.cron_expression)}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>recipients</span>
        <span style={css("color:var(--text-primary);")}>{recipients.length} address{recipients.length === 1 ? "" : "es"}</span>
        <span style={css("color:var(--text-faint);font-size:12px;")}>active</span>
        <span style={css("color:var(--text-primary);")}>{created.is_active ? "yes" : "no"}</span>
      </div>
    </div>
  );
}
