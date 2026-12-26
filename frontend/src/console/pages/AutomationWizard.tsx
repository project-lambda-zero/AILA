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
import type { ChangeEvent, JSX } from "react";

import type {
  AutomationSchedule,
  AutomationScheduleCreate,
} from "../../api/automation";
import { useAutomationActions, useCreateAutomationSchedule } from "../../api/automation";
import { useSystems } from "../../api/systems";
import type { EntityBindingProps, WindowChromeProps } from "../contract";
import { css } from "../css";
import { ConsoleWindow } from "../window";
import {
  apiErrMessage,
  fieldCol,
  helpText,
  labelStyle,
  SchedulePicker,
  selectStyle,
  WizardShell,
  KeyValueEditor,
  FieldError,
  kvRowsToObject,
  cronFromSchedule,
  initialSchedule,
} from "../wizards";
import type { KVRow, ScheduleState, WizardFieldIssue, WizardStepDef, WizardSummaryItem } from "../wizards";
import { ActionCatalog } from "./automation/ActionCatalog";
import { TypedArgsForm, automationArgumentId, parseParamSchema } from "./automation/args";
import { CreatedSchedulePanel, ScheduleReview } from "./automation/review";
import { nextRuns } from "./cronPreview";

/* -------------------------------------------------------------------------- *
 * step chrome -- the five steps as WizardStepDefs the shared WizardShell reads
 * for its `step N of M` strip, purpose line, and progress segments.
 * -------------------------------------------------------------------------- */

const WIZARD_STEPS: WizardStepDef[] = [
  { id: "action", title: "Choose an action", purpose: "Choose a platform-registered operation to schedule." },
  { id: "target", title: "Choose a target", purpose: "Bind the action to one of your registered systems." },
  { id: "schedule", title: "Set the schedule", purpose: "Choose when the action runs, using a preset or a custom cron in UTC." },
  { id: "arguments", title: "Configure arguments", purpose: "Supply the action parameters using its declared schema when available." },
  { id: "review", title: "Review and create", purpose: "Check every value before creating the automation schedule." },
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
      if (actionsQ.isError) return [{ label: "Action catalog", reason: "could not load; retry the catalog request", fieldId: "automation-action-catalog" }];
      return actionId.trim() === ""
        ? [{ label: "Action", reason: "choose one from the catalog", fieldId: "automation-action-catalog" }]
        : [];
    }
    if (n === 2) {
      return targetName.trim() === ""
        ? [{ label: "Target system", reason: "choose a registered system", fieldId: "automation-target-system" }]
        : [];
    }
    if (n === 3) {
      const fieldId = schedule.presetId === "custom" ? "automation-schedule-expression" : "automation-schedule-preset";
      if (cronExpr.trim() === "") return [{ label: "Schedule", reason: "choose a preset or enter a custom cron", fieldId }];
      if (cronRuns.length === 0) {
        return [{ label: "Schedule", reason: "no fire time in the next 370 days; adjust the expression", fieldId }];
      }
      return [];
    }
    if (n === 4 && parsedSchema) {
      const out: WizardFieldIssue[] = [];
      for (const requiredName of parsedSchema.required) {
        const schemaDefault = parsedSchema.props.find(([name]) => name === requiredName)?.[1].default;
        const currentValue = typedArgs[requiredName] === undefined ? schemaDefault : typedArgs[requiredName];
        if (currentValue === undefined || currentValue === null || String(currentValue).trim() === "") {
          out.push({ label: `Argument ${requiredName}`, reason: "enter a value", fieldId: automationArgumentId(requiredName) });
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
    setError(null);
    setStep(Math.min(step + 1, 5));
  };
  const goBack = (): void => {
    setError(null);
    setStep(Math.max(step - 1, 1));
  };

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
    return kvRowsToObject(kvRows);
  }, [parsedSchema, typedArgs, kvRows]);

  const canSubmit =
    step === 5 &&
    !created &&
    !createSchedule.isPending &&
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
      const result = await createSchedule.mutateAsync(body);
      setCreated(result);
    } catch (err) {
      setError(`Could not create the schedule: ${apiErrMessage(err)}`);
    }
  }

  /* ---- per-step body ---------------------------------------------------- */

  const step1 = (
    <ActionCatalog
      actions={actionRows}
      loading={actionsQ.isLoading}
      error={actionsQ.error ? apiErrMessage(actionsQ.error) : null}
      selectedId={actionId}
      onPick={(id) => setActionId(id)}
      onRetry={(): void => void actionsQ.refetch()}
    />
  );

  const step2 = (() => {
    if (systemsQ.isLoading) {
      return <span role="status" style={helpText}>Loading systems…</span>;
    }
    if (systemsQ.isError) {
      return (
        <div role="alert" style={fieldCol}>
          <span style={css("font-size:14px;color:var(--status-warn);")}>{`Could not load systems: ${apiErrMessage(systemsQ.error)}`}</span>
          <button type="button" onClick={(): void => void systemsQ.refetch()} style={css("min-height:40px;padding:8px 12px;align-self:flex-start;border:1px solid var(--accent);background:transparent;color:var(--text-primary);font-size:14px;cursor:pointer;")}>Retry loading systems</button>
        </div>
      );
    }
    if (systemRows.length === 0) {
      return <span style={css("font-size:14px;color:var(--status-warn);")}>No systems are registered. Add one from Admin → Systems, then return here.</span>;
    }
    const targetIssue = issues.find((issue) => issue.fieldId === "automation-target-system")?.reason;
    return (
      <div style={css("display:flex;flex-direction:column;gap:12px;")}>
        <p style={helpText}>The action runs against this registered system. The server verifies ownership before creating the schedule.</p>
        <div style={fieldCol}>
          <label htmlFor="automation-target-system" style={labelStyle}>Target system</label>
          <select
            id="automation-target-system"
            value={targetName}
            aria-invalid={Boolean(targetIssue)}
            aria-describedby={targetIssue ? "automation-target-system-error" : undefined}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void => setTargetName(event.target.value)}
            style={selectStyle}
          >
            {systemRows.map((system) => (
              <option key={system.id} value={system.name}>{`${system.name} — ${system.host}${system.distro ? ` (${system.distro})` : ""}`}</option>
            ))}
          </select>
          <FieldError fieldId="automation-target-system" message={targetIssue} />
        </div>
      </div>
    );
  })();

  const step3 = (
    <SchedulePicker
      idPrefix="automation-schedule"
      st={schedule}
      error={issues.find((issue) => issue.label === "Schedule")?.reason}
      onChange={(patch) => setSchedule((currentSchedule) => ({ ...currentSchedule, ...patch }))}
    />
  );

  const step4 = (
    <div style={css("display:flex;flex-direction:column;gap:12px;")}>
      {parsedSchema ? (
        <TypedArgsForm
          schema={parsedSchema}
          values={typedArgs}
          issues={issues}
          onChange={(name, value) => setTypedArgs((currentValues) => ({ ...currentValues, [name]: value }))}
        />
      ) : (
        <>
          <p style={helpText}>This action has no typed schema. Add only the key/value arguments its implementation accepts.</p>
          <KeyValueEditor idPrefix="automation-kwargs" rows={kvRows} onChange={setKvRows} />
        </>
      )}
    </div>
  );

  const step5 = (
    <ScheduleReview
      actionId={actionId}
      selectedAction={selectedAction}
      targetName={targetName}
      cronExpr={cronExpr}
      cronRuns={cronRuns}
      kwargs={kwargsForSubmit}
      enabled={enabled}
      onToggleEnabled={setEnabled}
    />
  );

  const stepBodies = [step1, step2, step3, step4, step5];
  const summary: WizardSummaryItem[] = [];
  if (step >= 2) summary.push({ label: "Action", value: selectedAction?.action_id ?? actionId });
  if (step >= 3) summary.push({ label: "Target system", value: targetName });
  if (step >= 4) summary.push({ label: "Schedule", value: cronExpr });
  if (step >= 5) {
    const argumentCount = Object.keys(kwargsForSubmit).length;
    summary.push({ label: "Arguments", value: argumentCount === 0 ? "None" : `${argumentCount} configured` });
  }

  /* ---- render ----------------------------------------------------------- */

  const statusStrip = (
    <>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          background: "var(--accent)",
          color: "var(--text-on-accent)",
          fontWeight: 700,
          letterSpacing: "0.14em",
        }}
      >
        {"admin \u00b7 new automation"}
      </span>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          textTransform: "none",
          letterSpacing: "0.03em",
          color: "var(--text-muted)",
        }}
      >
        POST /automation/schedules
      </span>
      <span style={{ flex: 1 }} />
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
        <main
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            gap: 14,
            overflow: "auto",
            padding: 18,
          }}
        >
          <CreatedSchedulePanel created={created} />
          <div>
            <button
              type="button"
              onClick={onBack}
              style={css(
                "padding:8px 14px;min-height:44px;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-primary);background:transparent;border:1px solid var(--border-soft);border-radius:4px;cursor:pointer;",
              )}
            >
              Close
            </button>
          </div>
        </main>
      ) : (
        <main style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <WizardShell
              heading="New automation"
              steps={WIZARD_STEPS}
              current={step - 1}
              issues={issues}
              summary={summary}
              onBack={goBack}
              onNext={goNext}
              onFinish={(): void => void onSubmit()}
              finishLabel="create schedule"
              busy={createSchedule.isPending}
              error={error}
              onRetry={(): void => void onSubmit()}
              retryLabel="Retry create schedule"
            >
              {stepBodies[step - 1]}
            </WizardShell>
          </div>
        </main>
      )}
    </ConsoleWindow>
  );
}
