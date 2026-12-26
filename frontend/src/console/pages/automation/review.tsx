/** Final automation review and post-create confirmation. */

import type { JSX } from "react";

import type { AutomationActionInfo, AutomationSchedule } from "../../../api/automation";
import CodeBlock from "../CodeBlock";
import { StructuredValue } from "../StructuredValue";
import { Panel } from "../../ui";
import { css } from "../../css";
import { helpText, WizardSummaryList } from "../../wizards";
import type { WizardSummaryItem } from "../../wizards";
import { formatFireTime, humanizeCron } from "../cronPreview";

export function ScheduleReview({
  actionId,
  selectedAction,
  targetName,
  cronExpr,
  cronRuns,
  kwargs,
  enabled,
  onToggleEnabled,
}: {
  actionId: string;
  selectedAction: AutomationActionInfo | null;
  targetName: string;
  cronExpr: string;
  cronRuns: Date[];
  kwargs: Record<string, unknown>;
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
}): JSX.Element {
  const items: WizardSummaryItem[] = [
    { label: "Action", value: actionId },
    { label: "Module", value: selectedAction?.module_id ?? "—" },
    { label: "Description", value: selectedAction?.description ?? "—" },
    { label: "Target system", value: targetName },
    { label: "Cron", value: cronExpr || "—" },
    { label: "In plain English", value: cronExpr ? humanizeCron(cronExpr) : "—" },
    {
      label: "Next runs",
      value: cronRuns.length > 0
        ? <span style={css("display:flex;flex-direction:column;gap:4px;")}>{cronRuns.map((date) => <span key={date.toISOString()}>{formatFireTime(date)}</span>)}</span>
        : "No fire time in the next 370 days",
    },
  ];
  return (
    <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}>
      <p style={helpText}>Review every value. Creating the schedule enables the runner to execute this action against the named system. Use Back to change any earlier choice.</p>
      <WizardSummaryList title="Schedule review" items={items} />
      <section aria-labelledby="automation-kwargs-review" style={css("min-width:0;")}>
        <h4 id="automation-kwargs-review" style={css("margin:0 0 8px;font-size:14px;")}>Action arguments</h4>
        {Object.keys(kwargs).length > 0 ? <StructuredValue value={kwargs} /> : <span style={css("font-size:14px;color:var(--text-muted);")}>No arguments</span>}
        <details style={css("margin-top:12px;font-size:14px;")}>
          <summary style={css("min-height:32px;cursor:pointer;")}>View raw JSON</summary>
          <div style={css("margin-top:8px;max-width:100%;overflow:auto;")}>
            <CodeBlock code={JSON.stringify(kwargs, null, 2)} language="json" />
          </div>
        </details>
      </section>
      <label htmlFor="automation-review-enabled" style={css("display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;color:var(--text-primary);cursor:pointer;")}>
        <input
          id="automation-review-enabled"
          type="checkbox"
          checked={enabled}
          onChange={(event) => onToggleEnabled(event.target.checked)}
          style={css("width:24px;height:24px;accent-color:var(--accent);")}
        />
        <span>{enabled ? "Enabled — the runner will pick this up on its next tick" : "Paused — create the schedule without running it"}</span>
      </label>
    </div>
  );
}

export function CreatedSchedulePanel({ created }: { created: AutomationSchedule }): JSX.Element {
  return (
    <Panel title="Schedule created" status={<span style={css("color:var(--status-ok);font-size:14px;")}>Saved</span>}>
      <WizardSummaryList
        title="Created schedule"
        items={[
          { label: "ID", value: String(created.id) },
          { label: "Action", value: created.action_id },
          { label: "Target system", value: created.target_name },
          { label: "Cron", value: created.cron_expression },
          { label: "In plain English", value: humanizeCron(created.cron_expression) },
          { label: "Enabled", value: created.enabled ? "Yes" : "No" },
        ]}
      />
    </Panel>
  );
}
