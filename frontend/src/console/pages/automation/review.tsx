/** Step 5 (review) and the post-create confirmation panel for the automation
 * wizard. */

import type { JSX, ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import type { AutomationActionInfo, AutomationSchedule } from "../../../api/automation";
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
  securityAction,
  grantRequired,
  onToggleEnabled,
}: {
  actionId: string;
  selectedAction: AutomationActionInfo | null;
  targetName: string;
  cronExpr: string;
  cronRuns: Date[];
  kwargsPreview: ReactNode;
  enabled: boolean;
  securityAction: boolean;
  grantRequired: boolean;
  onToggleEnabled: (enabled: boolean) => void;
}): JSX.Element {
  const humanCron = cronExpr ? humanizeCron(cronExpr) : "\u2014";

  return (
    <dl className="automation-review-grid grid grid-cols-[130px_1fr] gap-x-3 gap-y-2 rounded-md border border-border bg-muted/30 p-3 text-[13px]">
      <dt className="text-muted-foreground">action</dt><dd className="font-mono">{actionId}</dd>
      {selectedAction ? (
        <>
          <dt className="text-muted-foreground">module</dt><dd>{selectedAction.module_id}</dd>
          <dt className="text-muted-foreground">description</dt><dd>{selectedAction.description}</dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">target</dt><dd className="font-mono">{targetName}</dd>
      <dt className="text-muted-foreground">cron</dt><dd className="font-mono">{cronExpr || "—"}</dd>
      <dt className="text-muted-foreground">plain english</dt><dd>{humanCron}</dd>
      <dt className="text-muted-foreground">next runs</dt>
      <dd className="flex flex-col gap-1">
        {cronRuns.length > 0 ? cronRuns.map((date) => <span key={date.toISOString()}>{formatFireTime(date)}</span>) : <span className="text-destructive">no fire time in the next 370 days</span>}
      </dd>
      <dt className="text-muted-foreground">arguments</dt><dd className="min-w-0">{kwargsPreview}</dd>
      {selectedAction?.requires_icuhub_grant ? (
        <>
          <dt className="text-muted-foreground">ICUHUB grant</dt>
          <dd>{grantRequired ? "current active personal grant -- validated and attached on create" : "not attached while the schedule is created paused"}</dd>
        </>
      ) : null}
      {securityAction ? (
        <>
          <dt className="text-muted-foreground">missed occurrences</dt>
          <dd>coalesce to the latest occurrence only; no catch-up storm</dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">enabled</dt>
      <dd>
        {securityAction ? (
          <span className="text-muted-foreground">no -- created paused; enable explicitly from Admin Automation</span>
        ) : (
          <Field orientation="horizontal" className="items-center">
            <Checkbox aria-label="Schedule enabled" checked={enabled} onCheckedChange={onToggleEnabled} />
            <span className="text-muted-foreground">{enabled ? "yes -- the runner will pick this up on its next tick" : "no -- created but paused"}</span>
          </Field>
        )}
      </dd>
    </dl>
  );
}

/** Post-submit confirmation panel: the created schedule's server-side fields. */
export function CreatedSchedulePanel({ created }: { created: AutomationSchedule }): JSX.Element {
  return (
    <Alert className="border-primary bg-primary/10" role="status">
      <AlertTitle className="uppercase tracking-[0.14em] text-primary">schedule created</AlertTitle>
      <AlertDescription>
        <dl className="automation-review-grid grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-[13px] text-foreground">
          <dt className="text-muted-foreground">id</dt><dd className="break-all">{String(created.id)}</dd>
          <dt className="text-muted-foreground">action</dt><dd className="font-mono">{created.action_id}</dd>
          <dt className="text-muted-foreground">target</dt><dd className="font-mono">{created.target_name}</dd>
          <dt className="text-muted-foreground">cron</dt><dd className="font-mono">{created.cron_expression}</dd>
          <dt className="text-muted-foreground">timezone</dt><dd>{created.cron_timezone}</dd>
          <dt className="text-muted-foreground">plain english</dt><dd>{humanizeCron(created.cron_expression)}</dd>
          <dt className="text-muted-foreground">revision</dt><dd>{created.revision}</dd>
          <dt className="text-muted-foreground">enabled</dt><dd>{created.enabled ? "yes" : "no -- paused; creation did not execute an occurrence"}</dd>
        </dl>
      </AlertDescription>
    </Alert>
  );
}
