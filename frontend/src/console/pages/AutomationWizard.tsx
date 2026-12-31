/** Generic create surface for platform automation schedules. Security actions
 * retain their reviewed domain flow: inventory refresh is prefilled here;
 * assessment recurrence is configured from Pentest > Checks. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import type {
  AutomationSchedule,
  AutomationScheduleCreate,
  AutomationTargetKind,
} from "../../api/automation";
import { useAutomationActions, useCreateAutomationSchedule } from "../../api/automation";
import { requireCurrentIcuHubGrantId } from "../../api/icuhubGrant";
import { listPentestTargets, pentestKeys } from "../../api/pentest";
import { listPentestLiteLLMIntegrations, pentestLiteLLMKeys } from "../../api/pentestLiteLLM";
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
import "./automation/automation.css";

const WIZARD_STEPS: WizardStepDef[] = [
  { id: "action", title: "pick action", purpose: "choose a platform-registered operation to schedule." },
  { id: "target", title: "pick target", purpose: "bind the action to the exact resource kind it accepts." },
  { id: "schedule", title: "set schedule", purpose: "choose when it fires -- a preset or custom cron, in UTC." },
  { id: "arguments", title: "arguments", purpose: "review the action's typed parameters." },
  { id: "review", title: "review", purpose: "confirm the immutable schedule configuration, then create it." },
];

const TARGET_KINDS: readonly AutomationTargetKind[] = ["managed_system", "litellm_integration", "pentest_target"];
const OCCURRENCE_POLICY = "Missed occurrences coalesce to the latest occurrence only; no catch-up storm. Next occurrences are absolute UTC times.";

export interface AutomationPrefill {
  actionId: string;
  targetKind: AutomationTargetKind | null;
  targetId: string;
  error: string | null;
}

/** Only the two documented context parameters are consumed; credentials and
 * arbitrary action kwargs are never accepted through the window route. */
export function parseAutomationPrefill(value: string | null | undefined): AutomationPrefill {
  const raw = (value ?? "").trim();
  const [actionId = "", query = ""] = raw.split("?", 2);
  const params = new URLSearchParams(query);
  const rawKind = params.get("target_kind");
  const targetKind = TARGET_KINDS.find((kind) => kind === rawKind) ?? null;
  const targetId = (params.get("target_id") ?? "").trim();
  const error = rawKind && !targetKind
    ? "The automation prefill has an unsupported target kind."
    : targetId && !targetKind
      ? "The automation prefill target requires an explicit target kind."
      : null;
  return { actionId: actionId.trim(), targetKind, targetId, error };
}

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
  const prefill = useMemo(() => parseAutomationPrefill(investigationId), [investigationId]);
  const actionsQ = useAutomationActions();
  const systemsQ = useSystems(1, 200);
  const createSchedule = useCreateAutomationSchedule();
  const [step, setStep] = useState<number>(prefill.actionId ? 2 : 1);
  const [actionId, setActionId] = useState<string>(prefill.actionId);
  const [targetName, setTargetName] = useState<string>("");
  const [enabled, setEnabled] = useState<boolean>(true);
  const [schedule, setSchedule] = useState<ScheduleState>(initialSchedule);
  const [typedArgs, setTypedArgs] = useState<Record<string, unknown>>({});
  const [kvRows, setKvRows] = useState<KVRow[]>([]);
  const [created, setCreated] = useState<AutomationSchedule | null>(null);
  const [resolvingGrant, setResolvingGrant] = useState(false);
  const [error, setError] = useState<string | null>(prefill.error);
  const createdRef = useRef<HTMLElement>(null);

  const actionRows = actionsQ.data ?? [];
  const systemRows = systemsQ.data?.items ?? [];
  const selectedAction = useMemo(
    () => actionRows.find((action) => action.action_id === actionId) ?? null,
    [actionRows, actionId],
  );
  const targetKind = selectedAction?.target_kind ?? prefill.targetKind ?? "managed_system";
  const securityAction = targetKind !== "managed_system";
  const targetsQ = useQuery({
    queryKey: pentestKeys.targets,
    queryFn: listPentestTargets,
    enabled: targetKind === "pentest_target",
  });
  const liteLLMQ = useQuery({
    queryKey: pentestLiteLLMKeys.integrations,
    queryFn: listPentestLiteLLMIntegrations,
    enabled: targetKind === "litellm_integration",
  });
  const liteLLMIntegrations = useMemo(() => liteLLMQ.data ?? [], [liteLLMQ.data]);
  const selectedLiteLLMIntegration = liteLLMIntegrations.find((item) => item.integration_id === targetName) ?? null;
  const targetRows = (targetsQ.data ?? []).filter((target) => target.protocol === "a2a" && target.active !== false);
  const parsedSchema = useMemo(
    () => parseParamSchema(selectedAction?.param_schema ?? null),
    [selectedAction],
  );

  useEffect(() => {
    setTypedArgs({});
    setKvRows([]);
    setTargetName("");
    if (selectedAction) setEnabled((selectedAction.target_kind ?? "managed_system") === "managed_system");
  }, [actionId, selectedAction]);

  useEffect(() => {
    if (actionsQ.isLoading || actionsQ.isError || !actionId) return;
    if (!selectedAction) {
      setStep(1);
      setError(`Unknown automation action: ${actionId}`);
      return;
    }
    if (prefill.targetKind && selectedAction.target_kind !== prefill.targetKind) {
      setStep(1);
      setError("The prefilled target kind does not match the selected action.");
    }
  }, [actionsQ.isLoading, actionsQ.isError, actionId, selectedAction, prefill.targetKind]);

  useEffect(() => {
    if (created) createdRef.current?.focus();
  }, [created]);

  useEffect(() => {
    if (targetName || !selectedAction || (prefill.targetKind && prefill.targetKind !== selectedAction.target_kind)) return;
    if (targetKind === "managed_system" && systemRows.length > 0) {
      const requested = prefill.targetId
        ? systemRows.find((system) => system.name === prefill.targetId || String(system.id) === prefill.targetId)
        : systemRows[0];
      if (requested) setTargetName(requested.name);
      else if (prefill.targetId) setError("The prefilled managed system is not registered to this team.");
    } else if (targetKind === "litellm_integration" && liteLLMIntegrations.length > 0) {
      const requested = prefill.targetId
        ? liteLLMIntegrations.find((item) => item.integration_id === prefill.targetId)
        : liteLLMIntegrations[0];
      if (requested) setTargetName(requested.integration_id);
      else setError("The prefilled LiteLLM integration is not registered to this team.");
    } else if (targetKind === "pentest_target" && targetRows.length > 0) {
      const requested = prefill.targetId
        ? targetRows.find((target) => target.id === prefill.targetId)
        : targetRows[0];
      if (requested) setTargetName(requested.id);
      else if (prefill.targetId) setError("The prefilled assessment target is not an active native A2A target.");
    }
  }, [targetName, selectedAction, prefill, targetKind, systemRows, liteLLMIntegrations, targetRows]);

  const cronExpr = cronFromSchedule(schedule);
  const cronRuns = nextRuns(cronExpr, 3);
  const stepIssues = (n: number): WizardFieldIssue[] => {
    if (n === 1) {
      if (!actionId.trim()) return [{ label: "action", reason: "pick one from the catalog" }];
      if (actionsQ.isLoading) return [{ label: "action catalog", reason: "loading the registered actions" }];
      if (actionsQ.isError) return [{ label: "action catalog", reason: "retry the failed request before continuing" }];
      if (!selectedAction) return [{ label: "action", reason: "the prefilled action is not registered" }];
      return [];
    }
    if (n === 2) {
      if (targetKind === "litellm_integration") {
        if (liteLLMQ.isPending) return [{ label: "LiteLLM integrations", reason: "loading the registered integrations" }];
        if (liteLLMQ.isError) return [{ label: "LiteLLM integrations", reason: "retry the failed request before continuing" }];
        if (!targetName.trim()) return [{ label: "target", reason: "pick one LiteLLM integration" }];
        if (!selectedLiteLLMIntegration) return [{ label: "LiteLLM integration", reason: "select an integration registered to this team" }];
        if (!selectedLiteLLMIntegration.enabled) {
          return [{ label: "LiteLLM integration", reason: "enable the selected source before creating its refresh schedule" }];
        }
        return [];
      }
      if (!targetName.trim()) return [{ label: "target", reason: `pick one ${targetKind.replaceAll("_", " ")}` }];
      return [];
    }
    if (n === 3) {
      if (cronExpr.trim() === "") return [{ label: "schedule", reason: "choose a preset or type a custom cron" }];
      if (cronRuns.length === 0) return [{ label: "schedule", reason: "no fire time in the next 370 days; adjust the expression" }];
      return [];
    }
    if (n === 4 && actionId === "pentest.assess_target") {
      return [{ label: "assessment campaign", reason: "create this schedule from Pentest > Checks after exact campaign authorization" }];
    }
    if (n === 4 && parsedSchema) {
      const issues: WizardFieldIssue[] = [];
      for (const required of parsedSchema.required) {
        const current = typedArgs[required];
        if (current === undefined || current === null || String(current).trim() === "") {
          issues.push({ label: `argument \`${required}\``, reason: "required" });
        }
      }
      return issues;
    }
    return [];
  };

  const issues = stepIssues(step);
  const canAdvance = issues.length === 0;
  const goNext = (): void => {
    if (canAdvance) setStep(Math.min(step + 1, 5));
  };
  const goBack = (): void => setStep(Math.max(step - 1, 1));
  const kwargsForSubmit = useMemo<Record<string, unknown>>(() => {
    if (securityAction) return {};
    if (parsedSchema) {
      const output: Record<string, unknown> = {};
      for (const [name, spec] of parsedSchema.props) {
        const value = typedArgs[name] === undefined ? spec.default : typedArgs[name];
        if (value !== undefined) output[name] = value;
      }
      return output;
    }
    return kvRowsToKwargs(kvRows);
  }, [securityAction, parsedSchema, typedArgs, kvRows]);

  const grantRequired = selectedAction?.requires_icuhub_grant === true && (enabled || securityAction);
  const canSubmit = step === 5 && !created && !createSchedule.isPending && !resolvingGrant
    && actionId.trim() !== "" && targetName.trim() !== "" && cronExpr.trim() !== ""
    && (targetKind !== "litellm_integration" || selectedLiteLLMIntegration?.enabled === true)
    && actionId !== "pentest.assess_target";

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    const body: AutomationScheduleCreate = {
      action_id: actionId.trim(),
      target_name: targetName.trim(),
      cron_expression: cronExpr.trim(),
      cron_timezone: "UTC",
      enabled: securityAction ? false : enabled,
    };
    if (Object.keys(kwargsForSubmit).length > 0) body.action_kwargs = kwargsForSubmit;
    try {
      if (grantRequired) {
        setResolvingGrant(true);
        try {
          body.icuhub_grant_id = await requireCurrentIcuHubGrantId();
        } finally {
          setResolvingGrant(false);
        }
      }
      setCreated(await createSchedule.mutateAsync(body));
    } catch (submitError) {
      setError(apiErrMessage(submitError));
    }
  }

  const step1 = (
    <ActionCatalog
      actions={actionRows}
      loading={actionsQ.isLoading || actionsQ.isFetching}
      error={actionsQ.isError ? apiErrMessage(actionsQ.error) : null}
      onRetry={() => void actionsQ.refetch()}
      selectedId={actionId}
      onPick={(id) => {
        setActionId(id);
        setError(null);
      }}
    />
  );

  const step2 = (() => {
    if (targetKind === "managed_system") {
      if (systemsQ.isLoading) return <div className="flex items-center gap-2 text-[13px] text-muted-foreground"><Spinner aria-label="loading systems" /><span>loading systems…</span></div>;
      if (systemsQ.isError) return <Alert variant="destructive"><AlertTitle>Unable to load systems</AlertTitle><AlertDescription>{apiErrMessage(systemsQ.error)}</AlertDescription></Alert>;
      if (systemRows.length === 0) return <Alert><AlertDescription>no systems registered -- add one from admin · systems first, then return here.</AlertDescription></Alert>;
      return (
        <FieldGroup>
          <FieldDescription>The target is the registered system name validated against team ownership on create.</FieldDescription>
          <Field>
            <FieldLabel htmlFor="automation-target-system">target system</FieldLabel>
            <Select value={targetName} onValueChange={(value) => setTargetName(value ?? "")}>
              <SelectTrigger id="automation-target-system" aria-label="target system" className="w-full font-mono text-[13px]"><SelectValue /></SelectTrigger>
              <SelectContent>{systemRows.map((system) => <SelectItem key={system.id} value={system.name}>{`${system.name} — ${system.host}${system.distro ? ` (${system.distro})` : ""}`}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </FieldGroup>
      );
    }
    if (targetKind === "litellm_integration") {
      if (liteLLMQ.isPending) return <div className="flex items-center gap-2"><Spinner aria-label="loading LiteLLM integrations" /><span>Loading LiteLLM integrations…</span></div>;
      if (liteLLMQ.isError) return (
        <Alert variant="destructive">
          <AlertTitle>Unable to load LiteLLM integrations</AlertTitle>
          <AlertDescription>{apiErrMessage(liteLLMQ.error)}</AlertDescription>
          <Button type="button" variant="outline" onClick={() => void liteLLMQ.refetch()}>Retry LiteLLM integrations</Button>
        </Alert>
      );
      if (liteLLMIntegrations.length === 0) return <Alert><AlertTitle>No LiteLLM integrations are configured.</AlertTitle><AlertDescription>Create one in Pentest Live settings before scheduling inventory refresh.</AlertDescription></Alert>;
      return (
        <FieldGroup>
          <FieldDescription>Refreshes discovery data only. Never imports agents or starts assessments.</FieldDescription>
          {selectedLiteLLMIntegration && !selectedLiteLLMIntegration.enabled ? <Alert><AlertTitle>The selected integration is disabled.</AlertTitle></Alert> : null}
          <Field>
            <FieldLabel htmlFor="automation-target-litellm">LiteLLM integration</FieldLabel>
            <Select value={targetName} onValueChange={(value) => {
              setTargetName(value ?? "");
              setError(null);
            }}>
              <SelectTrigger id="automation-target-litellm" className="w-full"><SelectValue placeholder="Select an integration" /></SelectTrigger>
              <SelectContent>{liteLLMIntegrations.map((item) => <SelectItem key={item.integration_id} value={item.integration_id}>{item.gateway_url ?? "LiteLLM gateway"} · {item.integration_id}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </FieldGroup>
      );
    }
    if (targetsQ.isPending) return <div className="flex items-center gap-2"><Spinner aria-label="loading assessment targets" /><span>Loading assessment targets…</span></div>;
    if (targetsQ.isError) return <Alert variant="destructive"><AlertTitle>Unable to load assessment targets</AlertTitle><AlertDescription>{apiErrMessage(targetsQ.error)}</AlertDescription></Alert>;
    if (targetRows.length === 0) return <Alert><AlertTitle>No active native A2A targets are available.</AlertTitle></Alert>;
    return (
      <Field>
        <FieldLabel htmlFor="automation-target-pentest">Assessment target</FieldLabel>
        <Select value={targetName} onValueChange={(value) => setTargetName(value ?? "")}>
          <SelectTrigger id="automation-target-pentest" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{targetRows.map((target) => <SelectItem key={target.id} value={target.id}>{target.name} · {target.source_key ?? target.id}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
    );
  })();

  const step3 = (
    <SchedulePicker
      st={schedule}
      onChange={(patch) => setSchedule((current) => ({ ...current, ...patch }))}
      occurrencePolicy={securityAction ? OCCURRENCE_POLICY : undefined}
    />
  );
  const step4 = securityAction ? (
    actionId === "pentest.litellm_inventory_sync" ? (
      <Alert><AlertTitle>No arguments</AlertTitle><AlertDescription>Refreshes discovery data only. Never imports agents or starts assessments.</AlertDescription></Alert>
    ) : (
      <Alert><AlertTitle>Reviewed campaign required</AlertTitle><AlertDescription>Create assessment recurrence from Pentest &gt; Checks so the exact campaign, active profile, source fingerprint, and assessment authorization stay immutable. This wizard never accepts raw campaign JSON.</AlertDescription></Alert>
    )
  ) : parsedSchema ? (
    <TypedArgsForm schema={parsedSchema} values={typedArgs} onChange={(name, value) => setTypedArgs((current) => ({ ...current, [name]: value }))} />
  ) : <KeyvalEditor rows={kvRows} onChange={setKvRows} />;

  const kwargsPreview = securityAction ? <span>No arguments</span> : <StructuredData label="Scheduled arguments" value={kwargsForSubmit} />;
  const step5 = (
    <ScheduleReview
      actionId={actionId}
      selectedAction={selectedAction}
      targetName={targetName}
      cronExpr={cronExpr}
      cronRuns={cronRuns}
      kwargsPreview={kwargsPreview}
      enabled={securityAction ? false : enabled}
      securityAction={securityAction}
      grantRequired={grantRequired}
      onToggleEnabled={setEnabled}
    />
  );
  const stepBodies = [step1, step2, step3, step4, step5];
  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-[0.14em] text-primary-foreground">admin · new automation</span>
      <span className="flex items-center px-3 tracking-wide text-muted-foreground normal-case">POST /automation/schedules</span>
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
        <main ref={createdRef} tabIndex={-1} className="automation-wizard flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-5">
          <CreatedSchedulePanel created={created} />
          <div><Button type="button" variant="outline" className="min-h-8 px-4 font-mono text-[13px] uppercase" onClick={onBack}>close</Button></div>
        </main>
      ) : (
        <main className="automation-wizard flex min-h-0 flex-1 flex-col">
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
