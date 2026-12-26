/** Final scheduled-report review and post-create confirmation. */

import type { JSX } from "react";

import type { ScheduledReportKind, ScheduledReportRow } from "../../../api/scheduledReports";
import CodeBlock from "../CodeBlock";
import { StructuredValue } from "../StructuredValue";
import { Panel } from "../../ui";
import { css } from "../../css";
import { helpText, WizardSummaryList } from "../../wizards";
import type { WizardSummaryItem } from "../../wizards";
import { formatFireTime, humanizeCron } from "../cronPreview";

export function ReportReview({
  name,
  selectedKind,
  config,
  recipients,
  cronExpr,
  cronRuns,
  isActive,
  onToggleActive,
}: {
  name: string;
  selectedKind: ScheduledReportKind | null;
  config: Record<string, unknown>;
  recipients: string[];
  cronExpr: string;
  cronRuns: Date[];
  isActive: boolean;
  onToggleActive: (active: boolean) => void;
}): JSX.Element {
  const items: WizardSummaryItem[] = [
    { label: "Report name", value: name },
    { label: "Report kind", value: selectedKind ? `${selectedKind.name} (${selectedKind.report_type})` : "—" },
    {
      label: "Recipients",
      value: (
        <ul style={css("display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0;list-style:none;")}>
          {recipients.map((recipient, index) => (
            <li key={`${recipient}-${index}`} style={css("padding:4px 8px;border:1px solid var(--border-soft);border-radius:4px;overflow-wrap:anywhere;")}>{recipient}</li>
          ))}
        </ul>
      ),
    },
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
      <p style={helpText}>Review every value. Creating this report schedules delivery to every listed recipient. Use Back to change any earlier choice.</p>
      <WizardSummaryList title="Report review" items={items} />
      <section aria-labelledby="scheduled-report-config-review" style={css("min-width:0;")}>
        <h4 id="scheduled-report-config-review" style={css("margin:0 0 8px;font-size:14px;")}>Report options</h4>
        {Object.keys(config).length > 0 ? <StructuredValue value={config} /> : <span style={css("font-size:14px;color:var(--text-muted);")}>No options</span>}
        <details style={css("margin-top:12px;font-size:14px;")}>
          <summary style={css("padding:4px 0;cursor:pointer;")}>View raw JSON</summary>
          <div style={css("margin-top:8px;max-width:100%;overflow:auto;")}>
            <CodeBlock code={JSON.stringify(config, null, 2)} language="json" />
          </div>
        </details>
      </section>
      <label htmlFor="scheduled-report-review-active" style={css("display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;color:var(--text-primary);cursor:pointer;")}>
        <input
          id="scheduled-report-review-active"
          type="checkbox"
          checked={isActive}
          onChange={(event) => onToggleActive(event.target.checked)}
          style={css("width:24px;height:24px;accent-color:var(--accent);")}
        />
        <span>{isActive ? "Active — the scheduler will deliver this report" : "Paused — create the report without scheduling delivery"}</span>
      </label>
    </div>
  );
}

export function CreatedPanel({ created, recipients }: { created: ScheduledReportRow; recipients: string[] }): JSX.Element {
  return (
    <Panel title="Scheduled report created" status={<span style={css("color:var(--status-ok);font-size:14px;")}>Saved</span>}>
      <WizardSummaryList
        title="Created report"
        items={[
          { label: "ID", value: String(created.id) },
          { label: "Name", value: created.name },
          { label: "Report type", value: created.report_type },
          { label: "Cron", value: created.cron_expression },
          { label: "In plain English", value: humanizeCron(created.cron_expression) },
          { label: "Recipients", value: `${recipients.length} address${recipients.length === 1 ? "" : "es"}` },
          { label: "Active", value: created.is_active ? "Yes" : "No" },
        ]}
      />
    </Panel>
  );
}
