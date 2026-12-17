/**
 * AutomationWizard -- the bespoke create surface for admin automation
 * schedules (the action-catalog detail body lives in
 * ./automation/AutomationActionDetail). Opens as a registry window
 * (`admin:new-automation`) from the "+" button on the `admin:automation` list
 * and from the "schedule this action" button on the `admin:automation-actions`
 * catalog detail. Drives `POST /automation/schedules` (routers/automation.py)
 * over five steps:
 *
 *   1. pick an action from the live registry, grouped by module
 *   2. pick a target from the caller's own systems (/systems)
 *   3. schedule (shared preset picker + custom-cron + "next 3 runs" preview)
 *   4. arguments (typed form when the action's `param_schema` declares
 *      `properties`; keyval fallback otherwise -- today every action
 *      returns null and the fallback is what the operator sees)
 *   5. review + submit, then show the created schedule
 *
 * `investigationId` (the shell's generic prefill slot) carries an optional
 * pre-selected `action_id`: when set, step 1 is pre-filled and the wizard
 * opens on step 2. Every field maps 1:1 to the AutomationScheduleCreate
 * contract; there is no fabricated payload.
 */

import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import type {
  AutomationSchedule,
  AutomationScheduleCreate,
} from "../../api/automation";
import { useAutomationActions, useCreateAutomationSchedule } from "../../api/automation";
import { requireCurrentIcuHubGrantId } from "../../api/icuhubGrant";
import { useSystems } from "../../api/systems";
import type { EntityBindingProps, WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { StructuredData } from "../StructuredData";
import {
  apiErrMessage,
  SchedulePicker,
  WizardShell,
  cronFromSchedule,
  initialSchedule,
} from "../wizards";
import type { ScheduleState, WizardFieldIssue, WizardStepDef } from "../wizards";
import { ActionCatalog } from "./automation/ActionCatalog";
import { KeyvalEditor, TypedArgsForm, kvRowsToKwargs, parseParamSchema } from "./automation/args";
import type { KVRow } from "./automation/args";
import { CreatedSchedulePanel, ScheduleReview } from "./automation/review";
import { nextRuns } from "./cronPreview";

/* -------------------------------------------------------------------------- *
 * step chrome -- the five steps as WizardStepDefs the shared WizardShell reads
 * for its `step N of M` strip, purpose line, and progress bar.
 * -------------------------------------------------------------------------- */

const WIZARD_STEPS: WizardStepDef[] = [
  { id: "action", title: "pick action", purpose: "choose a platform-registered operation to schedule." },
  { id: "target", title: "pick target", purpose: "bind the action to one of your registered systems." },
  { id: "schedule", title: "set schedule", purpose: "choose when it fires -- a preset or a raw cron, in utc." },
  { id: "arguments", title: "arguments", purpose: "supply the action's parameters; typed when it declares a schema." },
  { id: "review", title: "review", purpose: "confirm the schedule, then submit it to the automation runner." },
];

export default function AutomationWizard(props: WindowChromeProps & EntityBindingProps): JSX.Element {
  const {
    investigationId,
    onBack,
    onMinimize,
    isFullscreen,
    onToggleFullscreen,
    windowId,
    title: windowTitle,
    isFocused,
    onFocus,
  } = props;

  const prefillActionId = (investigationId ?? "").trim();

  const actionsQ = useAutomationActions();
  const systemsQ = useSystems(1, 200);
  const createSchedule = useCreateAutomationSchedule();

  const actionRows = actionsQ.data ?? [];
  const systemRows = systemsQ.data?.items ?? [];

  const [step, setStep] = useState<number>(prefillActionId ? 2 : 1);
  const [actionId, setActionId] = useState<string>(prefillActionId);
  const [targetName, setTargetName] = useState<string>("");
  const [enabled, setEnabled] = useState<boolean>(true);
  const [schedule, setSchedule] = useState<ScheduleState>(initialSchedule);
  const [typedArgs, setTypedArgs] = useState<Record<string, unknown>>({});
  const [kvRows, setKvRows] = useState<KVRow[]>([]);
  const [created, setCreated] = useState<AutomationSchedule | null>(null);
  const [resolvingGrant, setResolvingGrant] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAction = useMemo(
    () => actionRows.find((a) => a.action_id === actionId) ?? null,
    [actionRows, actionId],
  );
  const parsedSchema = useMemo(
    () => parseParamSchema(selectedAction?.param_schema ?? null),
    [selectedAction],
  );

  // Reset typed-args + kv rows when the operator switches action, so a schema
  // shape from action A never leaks into a POST for action B.
  useEffect(() => {
    setTypedArgs({});
    setKvRows([]);
  }, [actionId]);

  // The system picker defaults to the first row once the fetch lands, so
  // step 2 has a sensible pre-filled value the operator can override.
  useEffect(() => {
    if (targetName === "" && systemRows.length > 0) {
      setTargetName(systemRows[0].name);
    }
  }, [systemRows, targetName]);

  const cronExpr = cronFromSchedule(schedule);
  const cronRuns = nextRuns(cronExpr, 3);

  // Per-step validation as the WizardShell contract wants it: an empty list
  // enables the shell's primary control; a non-empty list disables it AND the
  // shell renders each issue by label + reason (no silent disables).
  const stepIssues = (n: number): WizardFieldIssue[] => {
    if (n === 1) {
      return actionId.trim() === ""
        ? [{ label: "action", reason: "pick one from the catalog" }]
        : [];
    }
    if (n === 2) {
      return targetName.trim() === ""
        ? [{ label: "target system", reason: "pick a registered system" }]
        : [];
    }
    if (n === 3) {
      if (cronExpr.trim() === "") return [{ label: "schedule", reason: "choose a preset or type a custom cron" }];
      if (cronRuns.length === 0) {
        return [{ label: "schedule", reason: "no fire time in the next 370 days; adjust the expression" }];
      }
      return [];
    }
    if (n === 4 && parsedSchema) {
      const out: WizardFieldIssue[] = [];
      for (const req of parsedSchema.required) {
        const cur = typedArgs[req];
        if (cur === undefined || cur === null || String(cur).trim() === "") {
          out.push({ label: `argument \`${req}\``, reason: "required" });
        }
      }
      return out;
    }
    return [];
  };

  const issues = stepIssues(step);
  const canAdvance = issues.length === 0;

  const goNext = (): void => {
    if (!canAdvance) return;
    setStep(Math.min(step + 1, 5));
  };
  const goBack = (): void => setStep(Math.max(step - 1, 1));

  const kwargsForSubmit = useMemo<Record<string, unknown>>(() => {
    if (parsedSchema) {
      const out: Record<string, unknown> = {};
      for (const [name, spec] of parsedSchema.props) {
        const cur = typedArgs[name];
        const val = cur === undefined ? spec.default : cur;
        if (val === undefined) continue;
        out[name] = val;
      }
      return out;
    }
    return kvRowsToKwargs(kvRows);
  }, [parsedSchema, typedArgs, kvRows]);

  const canSubmit =
    step === 5 &&
    !created &&
    !createSchedule.isPending &&
    !resolvingGrant &&
    actionId.trim() !== "" &&
    targetName.trim() !== "" &&
    cronExpr.trim() !== "";

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    const body: AutomationScheduleCreate = {
      action_id: actionId.trim(),
      target_name: targetName.trim(),
      cron_expression: cronExpr.trim(),
      enabled,
    };
    if (Object.keys(kwargsForSubmit).length > 0) {
      body.action_kwargs = kwargsForSubmit;
    }
    try {
      if (enabled && selectedAction?.requires_icuhub_grant) {
        setResolvingGrant(true);
        try {
          body.icuhub_grant_id = await requireCurrentIcuHubGrantId();
        } finally {
          setResolvingGrant(false);
        }
      }
      const result = await createSchedule.mutateAsync(body);
      setCreated(result);
    } catch (err) {
      setError(apiErrMessage(err));
    }
  }

  /* ---- per-step body ---------------------------------------------------- */

  const step1 = (
    <ActionCatalog
      actions={actionRows}
      loading={actionsQ.isLoading}
      selectedId={actionId}
      onPick={(id) => setActionId(id)}
    />
  );

  const step2 = (() => {
    if (systemsQ.isLoading) {
      return (
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Spinner aria-label="loading systems" />
          <span>loading systems…</span>
        </div>
      );
    }
    if (systemRows.length === 0) {
      return (
        <Alert>
          <AlertDescription>no systems registered -- add one from admin · systems first, then return here.</AlertDescription>
        </Alert>
      );
    }
    return (
      <FieldGroup>
        <FieldDescription>
          the target is the system the action runs against. picking a row fills `target_name` with that system's registered name so the server-side ownership check succeeds; the server rejects unowned names with 403.
        </FieldDescription>
        <Field>
          <FieldLabel htmlFor="automation-target-system">target system</FieldLabel>
          <Select value={targetName} onValueChange={(value) => setTargetName(value ?? "")}>
            <SelectTrigger id="automation-target-system" aria-label="target system" className="w-full font-mono text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {systemRows.map((system) => (
                <SelectItem key={system.id} value={system.name}>
                  {`${system.name} — ${system.host}${system.distro ? ` (${system.distro})` : ""}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>
    );
  })();

  const step3 = (
    <SchedulePicker
      st={schedule}
      onChange={(patch) => setSchedule((s) => ({ ...s, ...patch }))}
    />
  );

  const step4 = parsedSchema ? (
    <TypedArgsForm
      schema={parsedSchema}
      values={typedArgs}
      onChange={(name, value) => setTypedArgs((s) => ({ ...s, [name]: value }))}
    />
  ) : (
    <KeyvalEditor rows={kvRows} onChange={setKvRows} />
  );

  const kwargsPreview = <StructuredData label="Scheduled arguments" value={kwargsForSubmit} />;

  const step5 = (
    <ScheduleReview
      actionId={actionId}
      selectedAction={selectedAction}
      targetName={targetName}
      cronExpr={cronExpr}
      cronRuns={cronRuns}
      kwargsPreview={kwargsPreview}
      enabled={enabled}
      onToggleEnabled={setEnabled}
    />
  );

  const stepBodies = [step1, step2, step3, step4, step5];

  /* ---- render ----------------------------------------------------------- */

  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-[0.14em] text-primary-foreground">
        admin · new automation
      </span>
      <span className="flex items-center px-3 tracking-wide text-muted-foreground normal-case">
        POST /automation/schedules
      </span>
      <span className="flex-1" />
    </>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={windowTitle}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      {created ? (
        <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-5">
          <CreatedSchedulePanel created={created} />
          <div>
            <Button type="button" variant="outline" className="min-h-8 px-4 font-mono text-[13px] uppercase" onClick={onBack}>
              close
            </Button>
          </div>
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <WizardShell
              heading="new automation"
              steps={WIZARD_STEPS}
              current={step - 1}
              issues={issues}
              onBack={goBack}
              onNext={goNext}
              onFinish={(): void => void onSubmit()}
              finishLabel="create schedule"
              busy={createSchedule.isPending || resolvingGrant}
              error={error}
              onRetry={(): void => void onSubmit()}
            >
              {stepBodies[step - 1]}
            </WizardShell>
          </div>
        </main>
      )}
    </ConsoleWindow>
  );
}
