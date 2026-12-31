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

import { Alert, AlertDescription } from "@/components/ui/alert";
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
  { id: "finish", title: "finish", purpose: "Mark onboarding complete. You can reopen this wizard from settings." },
];

const SOURCE_LABEL = {
  env: "environment",
  db: "stored config",
  default: "schema default",
} satisfies Record<OnboardingEntry["effectiveSource"], string>;

function SandboxProbeControl(): JSX.Element {
  const probe = useSandboxProbe();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase"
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
  const [summary] = description.split("\n\n");
  const hasMore = summary.length < description.length;
  const enabled = entry.valueType === "bool" && isTruthyConfig(entry.effectiveValue);
  const prereqBlocksEnable = entry.prerequisite !== null && !entry.prerequisite.ok;
  const isSandboxEntry = entry.key === "sandbox_backend" || entry.key === "dynamic_execution_enabled";

  const submit = (value: string, label: string): void => {
    write.mutate(
      { key: entry.key, value, valueType: entry.valueType },
      {
        onSuccess: (res) => {
          if (res.overriddenByEnv) {
            toast.info(`${entry.key} stored, but ${res.envKey} pins the live value`);
          } else {
            toast.success(`${entry.key} ${label}`);
          }
        },
        onError: (e) => toast.error(`${entry.key} update failed: ${apiErrDetail(e)}`),
      },
    );
  };

  const valueText = entry.secret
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
          aria-label={`${entry.key} value`}
          placeholder={entry.isSet ? "enter a new key to replace" : "enter key"}
          value={secretDraft}
          onChange={(event) => setSecretDraft(event.target.value)}
          className="min-w-[220px] flex-1 font-mono text-[13px]"
        />
        <Button
          type="button"
          className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase"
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
            className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase"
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
          <SelectTrigger aria-label={entry.key} className="min-w-[220px] font-mono text-[13px]">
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
          className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase"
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
        <CardTitle className="font-mono text-xs font-normal">{entry.key}</CardTitle>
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
            className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 self-start p-0 font-mono text-[13px]"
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
            <Button type="button" variant="outline" className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase" onClick={onOpenSandbox}>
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
  const isGodTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const schemaQ = usePlatformSchema(isGodTier);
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
  if (!isGodTier) {
    body = <span className="text-xs text-muted-foreground">Platform onboarding requires a platform administrator without team scope.</span>;
  } else if (schemaQ.isPending) {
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
        <Button type="button" variant="outline" className="min-h-8 [@media(any-pointer:coarse)]:min-h-11 px-3 font-mono text-[13px] uppercase" onClick={() => void schemaQ.refetch()}>
          retry
        </Button>
      </div>
    );
  } else {
    const category = CATEGORY_STEPS[step]?.id;
    if (category === undefined) {
      const enabledCount = schemaQ.data.entries.filter(
        (e) => !e.readOnly && e.valueType === "bool" && isTruthyConfig(e.effectiveValue),
      ).length;
      body = (
        <div className="flex flex-col gap-2.5">
          <span className="text-xs text-muted-foreground">
            {`${enabledCount} opt-in switch${enabledCount === 1 ? " is" : "es are"} on. Finishing records onboarding as complete; reopen this wizard any time from settings or the admin platform menu.`}
          </span>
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
          showPrimary={isGodTier && schemaQ.isSuccess}
        >
          {body}
        </WizardShell>
      </main>
    </ConsoleWindow>
  );
}
