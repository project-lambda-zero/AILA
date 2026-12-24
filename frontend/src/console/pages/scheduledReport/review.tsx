/** Step 5 (review) and the post-create confirmation panel for the
 * scheduled-report wizard. */

import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup } from "@/components/ui/field";
import type { ScheduledReportKind, ScheduledReportRow } from "../../../api/scheduledReports";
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
    <FieldGroup>
      <FieldDescription>
        review the report below; step 5 submits `POST /scheduled-reports`. the server re-validates the cron and stores the recipient + config payloads as serialized JSON.
      </FieldDescription>
      <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 rounded-md border border-border bg-muted/30 p-3 text-[13px]">
        <dt className="text-xs text-muted-foreground">name</dt><dd>{name}</dd>
        <dt className="text-xs text-muted-foreground">report kind</dt>
        <dd>{selectedKind ? <>{selectedKind.name} <span className="font-mono text-xs text-muted-foreground">{selectedKind.report_type}</span></> : "—"}</dd>
        <dt className="text-xs text-muted-foreground">options</dt>
        <dd className="flex flex-col gap-0.5 font-mono">
          {optionLines.length > 0 ? optionLines.map(([key, value]) => <span key={key}>{`${key} = ${value}`}</span>) : <span className="text-muted-foreground">(none)</span>}
        </dd>
        <dt className="text-xs text-muted-foreground">recipients</dt>
        <dd className="flex flex-wrap gap-1">{recipients.map((recipient) => <Badge key={recipient} variant="secondary">{recipient}</Badge>)}</dd>
        <dt className="text-xs text-muted-foreground">cron</dt><dd className="font-mono">{cronExpr || "—"}</dd>
        <dt className="text-xs text-muted-foreground">plain english</dt><dd>{humanCron}</dd>
        <dt className="text-xs text-muted-foreground">next runs</dt>
        <dd className="flex flex-col gap-0.5">
          {cronRuns.length > 0 ? cronRuns.map((date) => <span key={date.toISOString()}>{formatFireTime(date)}</span>) : <span className="text-destructive">no fire time in the next 370 days</span>}
        </dd>
        <dt className="text-xs text-muted-foreground">active</dt>
        <dd>
          <Field orientation="horizontal" className="items-center">
            <Checkbox aria-label="Report active" checked={isActive} onCheckedChange={onToggleActive} />
            <span className="text-muted-foreground">{isActive ? "yes -- the scheduler will pick this up on its next tick" : "no -- created but paused"}</span>
          </Field>
        </dd>
      </dl>
    </FieldGroup>
  );
}

/** Post-submit confirmation panel: the created report's server-side fields. */
export function CreatedPanel({ created, recipients }: { created: ScheduledReportRow; recipients: string[] }): JSX.Element {
  return (
    <Alert className="border-primary bg-primary/10" role="status">
      <AlertTitle className="uppercase tracking-[0.14em] text-primary">report created</AlertTitle>
      <AlertDescription>
        <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5 text-[13px] text-foreground">
          <dt className="text-xs text-muted-foreground">id</dt><dd className="break-all">{String(created.id)}</dd>
          <dt className="text-xs text-muted-foreground">name</dt><dd>{created.name}</dd>
          <dt className="text-xs text-muted-foreground">report type</dt><dd className="font-mono">{created.report_type}</dd>
          <dt className="text-xs text-muted-foreground">cron</dt><dd className="font-mono">{created.cron_expression}</dd>
          <dt className="text-xs text-muted-foreground">plain english</dt><dd>{humanizeCron(created.cron_expression)}</dd>
          <dt className="text-xs text-muted-foreground">recipients</dt><dd>{recipients.length} address{recipients.length === 1 ? "" : "es"}</dd>
          <dt className="text-xs text-muted-foreground">active</dt><dd>{created.is_active ? "yes" : "no"}</dd>
        </dl>
      </AlertDescription>
    </Alert>
  );
}
