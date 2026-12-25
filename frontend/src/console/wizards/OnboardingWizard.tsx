/** OnboardingWizard -- first-run platform onboarding (#246).
 *
 * Renders GET /config/platform/schema grouped by category, one step per
 * category plus a finish step. Every writable entry round-trips through
 * PUT /config/platform/<key>; the schema is refetched after each write so the
 * control always shows the value ConfigRegistry resolves (env > db > default).
 * Copy comes from the backend descriptions (PlatformConfigSchema field
 * metadata); nothing here re-authors it. Finishing writes
 * onboarding_completed=true so the console stops auto-opening the wizard. */

import { useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import type { OnboardingCategory, OnboardingEntry } from "../../api/onboarding";
import { isTruthyConfig, usePlatformSchema, useSetPlatformConfig } from "../../api/onboarding";
import { apiErrDetail } from "../../api/parse";
import { useSandboxProbe } from "../../api/sandbox";
import { useAuth } from "../../api/auth";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { toast } from "../toast";
import { ConsoleWindow } from "../window";
import { WizardShell } from "./WizardShell";
import type { WizardStepDef } from "./types";

const CATEGORY_STEPS = [
  {
    id: "capability",
    title: "capabilities",
    purpose: "Opt-in features. Each is inert until enabled and takes effect on the next turn or request.",
  },
  {
    id: "infra",
    title: "infrastructure",
    purpose: "Features that need a sandbox host, an optional package, or an external API key.",
  },
  {
    id: "operational",
    title: "operational posture",
    purpose: "Runtime posture switches, shown read-only. Change them on the admin config page.",
  },
] satisfies (WizardStepDef & { id: OnboardingCategory })[];

const STEPS: WizardStepDef[] = [
  ...CATEGORY_STEPS,
  { id: "finish", title: "review", purpose: "Review enabled features and prerequisites before marking onboarding complete." },
];

const SOURCE_LABEL = {
  env: "environment",
  db: "stored config",
  default: "schema default",
} satisfies Record<OnboardingEntry["effectiveSource"], string>;

const SETTING_LABELS: Record<string, string> = {
  vr_lateral_llm_enabled: "VR lateral LLM analysis",
  vr_explorer_enabled: "VR explorer",
  speculative_enabled: "Speculative analysis",
  prompt_layout_enabled: "Structured prompt layout",
  context_retrieved_enabled: "Retrieved context",
  context_shared_pool_enabled: "Shared context pool",
  routing_negative_feedback_enabled: "Routing feedback",
  lsp_enabled: "Language server integration",
  otel_enabled: "OpenTelemetry tracing",
  autopatch_enabled: "Automatic patching",
  sandbox_backend: "Sandbox backend",
  dynamic_execution_enabled: "Dynamic execution",
  symbolic_enabled: "Symbolic execution",
  retrieval_backend_voyage_api_key: "Voyage API key",
  retrieval_backend_jina_api_key: "Jina API key",
  retrieval_backend_qwen_reranker_api_key: "Qwen reranker API key",
  llm_kill_switch: "LLM kill switch",
  llm_pipeline_verify_default: "LLM pipeline verification",
  mcp_tool_hash_strict: "Strict MCP tool hashing",
  smtp_use_implicit_tls: "Implicit SMTP TLS",
  index_readiness_gate_enabled: "Index readiness gate",
  investigation_reconciler_periodic_enabled: "Periodic investigation reconciliation",
};

function settingLabel(key: string): string {
  const known = SETTING_LABELS[key];
  if (known) return known;
  const words = key.replace(/_enabled$/, "").split("_");
  const label = words.join(" ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function SandboxProbeControl(): JSX.Element {
  const probe = useSandboxProbe();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        className="min-h-8 px-3 font-mono text-[13px] uppercase"
        disabled={probe.isPending}
        onClick={() => probe.mutate(undefined, { onError: (error) => toast.error(`sandbox probe failed: ${apiErrDetail(error)}`) })}
      >
        {probe.isPending ? "probing…" : "probe sandbox host"}
      </Button>
      {probe.data ? (
        <span className="text-xs text-muted-foreground">
          {probe.data.ok ? "✓ " : "✗ "}
          {probe.data.detail} ({probe.data.duration_ms} ms)
        </span>
      ) : null}
    </div>
  );
}

function EntryCard(props: { entry: OnboardingEntry; onOpenSandbox: () => void }): JSX.Element {
  const { entry, onOpenSandbox } = props;
  const write = useSetPlatformConfig();
  const [expanded, setExpanded] = useState(false);
  const [secretDraft, setSecretDraft] = useState("");

  const description = entry.description.replace(/``/g, "");
  const label = settingLabel(entry.key);
  const [summary] = description.split("\n\n");
  const hasMore = summary.length < description.length;
  const enabled = entry.valueType === "bool" && isTruthyConfig(entry.effectiveValue);
  const prereqBlocksEnable = entry.prerequisite !== null && !entry.prerequisite.ok;
  const isSandboxEntry = entry.key === "sandbox_backend" || entry.key === "dynamic_execution_enabled";

  const submit = (value: string, actionLabel: string): void => {
    write.mutate(
      { key: entry.key, value, valueType: entry.valueType },
      {
        onSuccess: (res) => {
          if (res.overriddenByEnv) {
            toast.info(`${label} stored, but ${res.envKey} pins the live value`);
          } else {
            toast.success(`${label} ${actionLabel}`);
          }
        },
        onError: (e) => toast.error(`${label} update failed: ${apiErrDetail(e)}`),
      },
    );
  };

  const valueText = entry.valueType === "bool"
    ? enabled ? "enabled" : "disabled"
    : entry.secret
      ? entry.isSet
        ? "set"
        : "not set"
      : entry.effectiveValue === ""
        ? "(empty)"
        : entry.effectiveValue ?? "";

  let control: JSX.Element | null = null;
  if (entry.readOnly) {
    control = <span className="text-xs text-muted-foreground">read-only here; change it on the admin config page</span>;
  } else if (entry.secret) {
    control = (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="password"
          autoComplete="new-password"
          aria-label={`${label} value`}
          placeholder={entry.isSet ? "enter a new key to replace" : "enter key"}
          value={secretDraft}
          onChange={(event) => setSecretDraft(event.target.value)}
          className="min-w-[220px] flex-1 font-mono text-[13px]"
        />
        <Button
          type="button"
          className="min-h-8 px-3 font-mono text-[13px] uppercase"
          disabled={write.isPending || secretDraft.trim() === ""}
          onClick={() => {
            submit(secretDraft.trim(), "saved");
            setSecretDraft("");
          }}
        >
          {write.isPending ? "saving…" : "save"}
        </Button>
        {entry.isSet ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-8 px-3 font-mono text-[13px] uppercase"
            disabled={write.isPending}
            onClick={() => submit("", "cleared")}
          >
            clear
          </Button>
        ) : null}
      </div>
    );
  } else if (entry.choices !== null) {
    control = (
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={entry.effectiveValue ?? ""}
          disabled={write.isPending}
          onValueChange={(value) => {
            if (value !== null) submit(value, `set to ${value}`);
          }}
        >
          <SelectTrigger aria-label={label} className="min-w-[220px] font-mono text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {entry.choices.map((choice) => (
              <SelectItem key={choice} value={choice}>{choice}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {write.isPending ? <span className="text-xs text-muted-foreground">saving…</span> : null}
      </div>
    );
  } else if (entry.valueType === "bool") {
    const canToggle = !write.isPending && (enabled || !prereqBlocksEnable);
    control = (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={enabled ? "outline" : "default"}
          className="min-h-8 px-3 font-mono text-[13px] uppercase"
          disabled={!canToggle}
          onClick={() => submit(enabled ? "false" : "true", enabled ? "disabled" : "enabled")}
        >
          {write.isPending ? "saving…" : enabled ? "disable" : "enable"}
        </Button>
        {!enabled && prereqBlocksEnable ? (
          <span className="text-xs text-muted-foreground">enable is blocked until the prerequisite below is met</span>
        ) : null}
      </div>
    );
  }

  return (
    <Card size="sm" className="gap-2">
      <CardHeader className="flex flex-wrap items-baseline gap-2.5">
        <div className="min-w-0">
          <CardTitle className="text-sm font-medium">{label}</CardTitle>
          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">{entry.key}</div>
        </div>
        <Badge variant={enabled ? "default" : "secondary"}>{valueText}</Badge>
        <span className="text-xs text-muted-foreground">
          via {SOURCE_LABEL[entry.effectiveSource]}
          {entry.secret || entry.defaultValue === null ? "" : ` · default ${entry.defaultValue || "(empty)"}`}
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="whitespace-pre-line text-[13px] leading-relaxed text-muted-foreground">{expanded ? description : summary}</div>
        {hasMore ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="min-h-8 self-start p-0 font-mono text-[13px]"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "show less" : "show full description"}
          </Button>
        ) : null}
        {entry.overriddenByEnv ? (
          <Alert role="status">
            <AlertDescription>
              {`${entry.envKey} is set in the environment and pins the live value. A change here is stored but stays inactive until that variable is removed.`}
            </AlertDescription>
          </Alert>
        ) : null}
        {entry.prerequisite ? (
          <Alert role={entry.prerequisite.ok ? "status" : "alert"} variant={entry.prerequisite.ok ? "default" : "destructive"}>
            <AlertDescription>
              {entry.prerequisite.ok ? "✓ " : "✗ "}
              {`${entry.prerequisite.name}: ${entry.prerequisite.detail}`}
            </AlertDescription>
          </Alert>
        ) : null}
        {control}
        {isSandboxEntry ? (
          <div className="flex flex-wrap items-center gap-2">
            <SandboxProbeControl />
            <Button type="button" variant="outline" className="min-h-8 px-3 font-mono text-[13px] uppercase" onClick={onOpenSandbox}>
              open sandbox page
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export default function OnboardingWizard(props: WindowChromeProps & PageOpenerProps): JSX.Element {
  const { windowId, title, isFullscreen, isFocused, onFocus, onBack, onMinimize, onToggleFullscreen, onOpenPage } = props;
  const isPlatformAdmin = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const schemaQ = usePlatformSchema(isPlatformAdmin);
  const finish = useSetPlatformConfig();
  const [step, setStep] = useState(0);

  const onFinish = (): void => {
    finish.mutate(
      { key: "onboarding_completed", value: "true", valueType: "bool" },
      {
        onSuccess: () => {
          toast.success("platform onboarding complete");
          onBack();
        },
        onError: (e) => toast.error(`finishing onboarding failed: ${apiErrDetail(e)}`),
      },
    );
  };

  let body: JSX.Element;
  if (schemaQ.isPending) {
    body = (
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner aria-label="loading platform configuration" />
        loading platform configuration…
      </span>
    );
  } else if (schemaQ.isError) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <Alert variant="destructive">
          <AlertDescription>{`could not load the platform schema: ${apiErrDetail(schemaQ.error)}`}</AlertDescription>
        </Alert>
        <Button type="button" variant="outline" className="min-h-8 px-3 font-mono text-[13px] uppercase" onClick={() => void schemaQ.refetch()}>
          retry
        </Button>
      </div>
    );
  } else {
    const category = CATEGORY_STEPS[step]?.id;
    if (category === undefined) {
      const enabledFeatures = schemaQ.data.entries.filter(
        (entry) => !entry.readOnly && entry.valueType === "bool" && isTruthyConfig(entry.effectiveValue),
      );
      const prerequisites = schemaQ.data.entries.filter((entry) => entry.prerequisite !== null);
      body = (
        <div className="flex flex-col gap-4 text-sm">
          <p className="m-0 text-muted-foreground">
            Finishing records this review as complete. It does not change any feature settings. You can reopen the wizard from settings.
          </p>
          <section aria-label="Enabled features" className="flex flex-col gap-2">
            <h3 className="m-0 text-sm font-medium">Enabled features</h3>
            {enabledFeatures.length > 0 ? (
              <ul className="m-0 list-disc space-y-1 pl-5">
                {enabledFeatures.map((entry) => <li key={entry.key}>{settingLabel(entry.key)}</li>)}
              </ul>
            ) : (
              <p className="m-0 text-muted-foreground">No optional features are enabled.</p>
            )}
          </section>
          <section aria-label="Prerequisites" className="flex flex-col gap-2">
            <h3 className="m-0 text-sm font-medium">Prerequisites</h3>
            {prerequisites.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {prerequisites.map((entry) => {
                  const prerequisite = entry.prerequisite;
                  if (prerequisite === null) return null;
                  return (
                    <li key={entry.key} className="rounded-md border border-border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{settingLabel(entry.key)}: {prerequisite.name}</span>
                        <Badge variant={prerequisite.ok ? "default" : "secondary"}>
                          {prerequisite.ok ? "ready" : "needs attention"}
                        </Badge>
                      </div>
                      <p className="mb-0 mt-1 text-xs text-muted-foreground">{prerequisite.detail}</p>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="m-0 text-muted-foreground">No prerequisite checks are defined for these settings.</p>
            )}
          </section>
          {schemaQ.data.onboardingCompleted ? (
            <Alert role="status"><AlertDescription>Onboarding was already completed.</AlertDescription></Alert>
          ) : null}
        </div>
      );
    } else {
      const entries = schemaQ.data.entries.filter((entry) => entry.category === category);
      body = (
        <div className="flex flex-col gap-2.5">
          {entries.map((entry) => (
            <EntryCard
              key={entry.key}
              entry={entry}
              onOpenSandbox={() => onOpenPage?.("admin", "sandbox", "sandbox")}
            />
          ))}
        </div>
      );
    }
  }

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      <main className="flex min-h-0 flex-1 flex-col">
        {!isPlatformAdmin ? (
          <div className="flex flex-1 items-start p-5">
            <Alert className="max-w-lg">
              <AlertTitle>Administrator access required</AlertTitle>
              <AlertDescription>
                Platform onboarding is available only to platform administrators. Contact a platform administrator to review these settings.
              </AlertDescription>
            </Alert>
          </div>
        ) : (
          <WizardShell
            heading="platform onboarding"
            steps={STEPS}
            current={step}
            issues={[]}
            onBack={() => setStep((s) => Math.max(0, s - 1))}
            onNext={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
            onFinish={onFinish}
            finishLabel="finish onboarding"
            busy={finish.isPending}
            showPrimary={schemaQ.isSuccess}
          >
            {body}
          </WizardShell>
        )}
      </main>
    </ConsoleWindow>
  );
}
