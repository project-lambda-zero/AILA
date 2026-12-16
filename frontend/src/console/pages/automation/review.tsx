/** Step 5 (review) and the post-create confirmation panel for the automation
 * wizard. */

import type { ChangeEvent, JSX, ReactNode } from "react";

import type { AutomationActionInfo, AutomationSchedule } from "../../../api/automation";
import { css } from "../../css";
import { formatFireTime, humanizeCron } from "../cronPreview";

/** Step 5: the review grid the operator confirms before submit. */
export function ScheduleReview({
  actionId,
  selectedAction,
  targetName,
  cronExpr,
  cronRuns,
  kwargsPreview,
  enabled,
  onToggleEnabled,
}: {
  actionId: string;
  selectedAction: AutomationActionInfo | null;
  targetName: string;
  cronExpr: string;
  cronRuns: Date[];
  kwargsPreview: ReactNode;
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
}): JSX.Element {
  const humanCron = cronExpr ? humanizeCron(cronExpr) : "\u2014";
  return (
    <div style={css("display:flex;flex-direction:column;gap:12px;")}>
      <div
        style={css(
          "padding:var(--space-3);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);display:grid;grid-template-columns:130px 1fr;gap:var(--space-2) var(--space-3);font-size:13px;",
        )}
      >
        <span style={css("color:var(--text-faint);")}>action</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{actionId}</span>
        {selectedAction ? (
          <>
            <span style={css("color:var(--text-faint);")}>module</span>
            <span style={css("color:var(--text-primary);")}>{selectedAction.module_id}</span>
            <span style={css("color:var(--text-faint);")}>description</span>
            <span style={css("color:var(--text-primary);")}>{selectedAction.description}</span>
          </>
        ) : null}
        <span style={css("color:var(--text-faint);")}>target</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{targetName}</span>
        <span style={css("color:var(--text-faint);")}>cron</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{cronExpr || "\u2014"}</span>
        <span style={css("color:var(--text-faint);")}>plain english</span>
        <span style={css("color:var(--text-primary);")}>{humanCron}</span>
        <span style={css("color:var(--text-faint);")}>next runs</span>
        <span style={css("color:var(--text-primary);display:flex;flex-direction:column;gap:var(--space-1);")}>
          {cronRuns.length > 0
            ? cronRuns.map((d) => <span key={d.toISOString()}>{formatFireTime(d)}</span>)
            : <span style={css("color:var(--status-warn);")}>{"no fire time in the next 370 days"}</span>}
        </span>
        <span style={css("color:var(--text-faint);")}>arguments</span>
        <div style={css("min-width:0;color:var(--text-primary);")}>{kwargsPreview}</div>
        {selectedAction?.requires_icuhub_grant ? (
          <>
            <span style={css("color:var(--text-faint);")}>ICUHUB grant</span>
            <span style={css("color:var(--text-primary);")}>
              {enabled
                ? "current active personal grant -- validated and attached on create"
                : "not attached while the schedule is created paused"}
            </span>
          </>
        ) : null}
        <span style={css("color:var(--text-faint);")}>enabled</span>
        <label style={css("display:flex;align-items:center;gap:var(--space-2);font-size:13px;color:var(--text-muted);cursor:pointer;")}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e: ChangeEvent<HTMLInputElement>): void => onToggleEnabled(e.target.checked)}
          />
          {enabled ? "yes -- the runner will pick this up on its next tick" : "no -- created but paused"}
        </label>
      </div>
    </div>
  );
}

/** Post-submit confirmation panel: the created schedule's server-side fields. */
export function CreatedSchedulePanel({ created }: { created: AutomationSchedule }): JSX.Element {
  return (
    <div
      style={css(
        "display:flex;flex-direction:column;gap:12px;padding:var(--space-4);border:1px solid var(--status-ok);border-radius:3px;background:color-mix(in srgb,var(--status-ok) 8%,transparent);",
      )}
    >
      <div style={css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--status-ok);")}>
        {"schedule created"}
      </div>
      <div style={css("display:grid;grid-template-columns:130px 1fr;gap:var(--space-1) var(--space-3);font-size:13px;")}>
        <span style={css("color:var(--text-faint);")}>id</span>
        <span style={css("color:var(--text-primary);word-break:break-all;")}>{String(created.id)}</span>
        <span style={css("color:var(--text-faint);")}>action</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{created.action_id}</span>
        <span style={css("color:var(--text-faint);")}>target</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{created.target_name}</span>
        <span style={css("color:var(--text-faint);")}>cron</span>
        <span style={css("color:var(--text-primary);font-family:var(--font-mono);")}>{created.cron_expression}</span>
        <span style={css("color:var(--text-faint);")}>plain english</span>
        <span style={css("color:var(--text-primary);")}>{humanizeCron(created.cron_expression)}</span>
        <span style={css("color:var(--text-faint);")}>enabled</span>
        <span style={css("color:var(--text-primary);")}>{created.enabled ? "yes" : "no"}</span>
      </div>
    </div>
  );
}
