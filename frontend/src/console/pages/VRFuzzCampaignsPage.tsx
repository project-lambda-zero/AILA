import { lazy, useMemo, useState } from "react";
import type { JSX } from "react";

import { useTargets, useWorkspaces } from "../../api/intake";
import {
  useCreateFuzzCampaign,
  type FuzzEngineId,
  type FuzzStrategyId,
  type VRFuzzCampaignCreatePayload,
} from "../../api/fuzz";
import { apiErrDetail } from "../../api/parse";
import { useSystems } from "../../api/systems";
import type { ModulePageProps } from "../contract";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import ConfiguredDataPage from "./ConfiguredDataPage";

const FuzzCampaignDetail = lazy(() => import("./FuzzCampaignDetail"));

const ENGINES: FuzzEngineId[] = ["afl++", "afl++_qemu", "libfuzzer", "honggfuzz", "fuzzilli_v8", "v8_d8_sbx", "jazzer", "cargo-fuzz", "go-fuzz", "atheris"];
const STRATEGIES: FuzzStrategyId[] = ["mutational", "coverage_guided", "differential", "generative", "grammar"];

/** Key=value lines preserve the existing keyval form's string-valued contract
 * without introducing a raw-JSON editor. */
function parseConfig(text: string): Record<string, unknown> | string {
  const result: Record<string, unknown> = {};
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const separator = line.indexOf("=");
    if (separator < 1) return "Use one key=value pair per line; every key must be non-empty.";
    const key = line.slice(0, separator).trim();
    if (!key) return "Configuration keys must be non-empty.";
    result[key] = line.slice(separator + 1).trim();
  }
  return result;
}

export function VRFuzzCampaignCreateDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const targets = useTargets("vr");
  const workspaces = useWorkspaces("vr");
  const systems = useSystems(1, 200);
  const create = useCreateFuzzCampaign();

  const [targetId, setTargetId] = useState("");
  const [name, setName] = useState("");
  const [engineId, setEngineId] = useState<FuzzEngineId | "">("");
  const [strategyId, setStrategyId] = useState<FuzzStrategyId | "">("");
  const [engineConfigText, setEngineConfigText] = useState("");
  const [strategyConfigText, setStrategyConfigText] = useState("");
  const [duration, setDuration] = useState("");
  const [systemId, setSystemId] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  const targetRows = targets.data ?? [];
  const workspaceRows = workspaces.data ?? [];
  const systemRows = systems.data?.items ?? [];
  const selectedTarget = targetRows.find((target) => target.id === targetId) ?? null;
  const workspaceId = selectedTarget?.workspace_id?.trim() ?? "";
  const selectedWorkspace = workspaceRows.find((workspace) => workspace.id === workspaceId) ?? null;
  const durationNumber = useMemo(() => {
    if (!duration.trim()) return undefined;
    const value = Number(duration);
    return Number.isInteger(value) && value >= 1 && value <= 720 ? value : Number.NaN;
  }, [duration]);

  const submit = (): void => {
    const nextErrors: Record<string, string | undefined> = {};
    if (!selectedTarget || !workspaceId) nextErrors.target = "Select a target with a registered workspace.";
    if (!name.trim()) nextErrors.name = "Enter a campaign name.";
    if (!engineId) nextErrors.engine = "Select a fuzzing engine.";
    if (!strategyId) nextErrors.strategy = "Select a fuzzing strategy.";
    if (durationNumber !== undefined && Number.isNaN(durationNumber)) {
      nextErrors.duration = "Duration must be a whole number from 1 to 720 hours.";
    }
    const engineConfig = parseConfig(engineConfigText);
    const strategyConfig = parseConfig(strategyConfigText);
    if (typeof engineConfig === "string") nextErrors.engineConfig = engineConfig;
    if (typeof strategyConfig === "string") nextErrors.strategyConfig = strategyConfig;
    setErrors(nextErrors);
    const firstInvalid = ["target", "name", "engine", "strategy", "engineConfig", "strategyConfig", "duration"]
      .find((field) => nextErrors[field]);
    if (firstInvalid) {
      const fieldIds: Record<string, string> = {
        target: "fuzz-target",
        name: "fuzz-name",
        engine: "fuzz-engine",
        strategy: "fuzz-strategy",
        engineConfig: "fuzz-engine-config",
        strategyConfig: "fuzz-strategy-config",
        duration: "fuzz-duration",
      };
      document.getElementById(fieldIds[firstInvalid])?.focus();
      return;
    }
    if (!selectedTarget || !engineId || !strategyId || typeof engineConfig === "string" || typeof strategyConfig === "string") return;
    const payload: VRFuzzCampaignCreatePayload = {
      target_id: selectedTarget.id,
      workspace_id: workspaceId,
      name: name.trim(),
      engine_id: engineId,
      strategy_id: strategyId,
      engine_config: engineConfig,
      strategy_config: strategyConfig,
      ...(durationNumber !== undefined ? { duration_hours: durationNumber } : {}),
      ...(systemId ? { analysis_system_id: Number(systemId) } : {}),
      notes: notes.trim(),
    };
    create.mutate(payload, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent showCloseButton={false} aria-modal="true" aria-label="New fuzz campaign" className="flex max-h-[90vh] w-[min(760px,94vw)] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
            <DialogTitle>New fuzz campaign</DialogTitle>
            <DialogDescription>Select a target first. Its workspace is derived and locked so campaign provenance cannot drift.</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 py-4">
            <FieldGroup className="gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="fuzz-target">Target</FieldLabel>
                  {targets.isError ? (
                    <Alert variant="destructive"><AlertTitle>Could not load targets</AlertTitle><AlertDescription>{apiErrDetail(targets.error)}</AlertDescription><Button type="button" variant="outline" size="sm" onClick={() => void targets.refetch()}>Retry targets</Button></Alert>
                  ) : (
                    <Select value={targetId || null} onValueChange={(value) => { setTargetId(value ?? ""); setErrors((current) => ({ ...current, target: undefined })); }} disabled={targets.isLoading || targetRows.length === 0}>
                      <SelectTrigger
                        id="fuzz-target"
                        aria-label="target"
                        className="w-full"
                        aria-required="true"
                        aria-invalid={errors.target ? true : undefined}
                        aria-describedby={`fuzz-target-help${errors.target ? " fuzz-target-error" : ""}`}
                      ><SelectValue placeholder={targets.isLoading ? "Loading targets…" : "Select a target"} /></SelectTrigger>
                      <SelectContent>{targetRows.map((target) => <SelectItem key={target.id} value={target.id} disabled={!target.workspace_id}>{target.display_name} · {target.kind}{target.workspace_name ? ` · ${target.workspace_name}` : ""}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  <FieldDescription id="fuzz-target-help">Only a target with a registered workspace can be used.</FieldDescription>
                  {!targets.isLoading && !targets.isError && targetRows.length === 0 ? <FieldDescription>No targets available. Create one from VR · Targets before configuring a campaign.</FieldDescription> : null}
                  {errors.target ? <FieldError id="fuzz-target-error">{errors.target}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="fuzz-workspace">Workspace (derived from target)</FieldLabel>
                  <Select items={workspaceRows.map((workspace) => ({ value: workspace.id, label: workspace.name }))} value={workspaceId || null} disabled>
                    <SelectTrigger id="fuzz-workspace" aria-label="workspace" className="w-full" aria-describedby="fuzz-workspace-help"><SelectValue placeholder="Derived from target" /></SelectTrigger>
                    <SelectContent>{workspaceRows.map((workspace) => <SelectItem key={workspace.id} value={workspace.id}>{workspace.name}</SelectItem>)}</SelectContent>
                  </Select>
                  <FieldDescription id="fuzz-workspace-help">{selectedTarget ? (selectedWorkspace?.name ?? selectedTarget.workspace_name ?? workspaceId) : "Choose a target to lock its workspace."}</FieldDescription>
                  {workspaces.isError ? <FieldDescription>Workspace names could not be refreshed: {apiErrDetail(workspaces.error)}</FieldDescription> : null}
                  {!workspaces.isLoading && !workspaces.isError && workspaceRows.length === 0 ? <Empty className="gap-0 border-0 p-2"><EmptyDescription>No workspaces available. Create a workspace and target first.</EmptyDescription></Empty> : null}
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="fuzz-name">Campaign name</FieldLabel>
                <Input
                  id="fuzz-name"
                  value={name}
                  maxLength={255}
                  required
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={errors.name ? "fuzz-name-error" : undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (errors.name) setErrors((current) => ({ ...current, name: undefined }));
                  }}
                />
                {errors.name ? <FieldError id="fuzz-name-error">{errors.name}</FieldError> : null}
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="fuzz-engine">Engine</FieldLabel>
                  <Select value={engineId || null} onValueChange={(value) => { if (ENGINES.includes(value as FuzzEngineId)) setEngineId(value as FuzzEngineId); setErrors((current) => ({ ...current, engine: undefined })); }}>
                    <SelectTrigger
                      id="fuzz-engine"
                      aria-label="engine"
                      className="w-full"
                      aria-required="true"
                      aria-invalid={errors.engine ? true : undefined}
                      aria-describedby={`fuzz-engine-help${errors.engine ? " fuzz-engine-error" : ""}`}
                    ><SelectValue placeholder="Select an engine" /></SelectTrigger>
                    <SelectContent>{ENGINES.map((engine) => <SelectItem key={engine} value={engine}>{engine}</SelectItem>)}</SelectContent>
                  </Select>
                  <FieldDescription id="fuzz-engine-help">Required engine identifier used for the campaign.</FieldDescription>
                  {errors.engine ? <FieldError id="fuzz-engine-error">{errors.engine}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="fuzz-strategy">Strategy</FieldLabel>
                  <Select value={strategyId || null} onValueChange={(value) => { if (STRATEGIES.includes(value as FuzzStrategyId)) setStrategyId(value as FuzzStrategyId); setErrors((current) => ({ ...current, strategy: undefined })); }}>
                    <SelectTrigger
                      id="fuzz-strategy"
                      aria-label="strategy"
                      className="w-full"
                      aria-required="true"
                      aria-invalid={errors.strategy ? true : undefined}
                      aria-describedby={`fuzz-strategy-help${errors.strategy ? " fuzz-strategy-error" : ""}`}
                    ><SelectValue placeholder="Select a strategy" /></SelectTrigger>
                    <SelectContent>{STRATEGIES.map((strategy) => <SelectItem key={strategy} value={strategy}>{strategy.replaceAll("_", " ")}</SelectItem>)}</SelectContent>
                  </Select>
                  <FieldDescription id="fuzz-strategy-help">Required strategy identifier used for the campaign.</FieldDescription>
                  {errors.strategy ? <FieldError id="fuzz-strategy-error">{errors.strategy}</FieldError> : null}
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="fuzz-engine-config">Engine config</FieldLabel>
                  <Textarea
                    id="fuzz-engine-config"
                    value={engineConfigText}
                    aria-invalid={errors.engineConfig ? true : undefined}
                    aria-describedby={`fuzz-engine-config-help${errors.engineConfig ? " fuzz-engine-config-error" : ""}`}
                    onChange={(event) => {
                      setEngineConfigText(event.target.value);
                      if (errors.engineConfig) setErrors((current) => ({ ...current, engineConfig: undefined }));
                    }}
                    placeholder="parallel_jobs=2"
                  />
                  <FieldDescription id="fuzz-engine-config-help">Optional key=value pairs, one per line.</FieldDescription>
                  {errors.engineConfig ? <FieldError id="fuzz-engine-config-error">{errors.engineConfig}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="fuzz-strategy-config">Strategy config</FieldLabel>
                  <Textarea
                    id="fuzz-strategy-config"
                    value={strategyConfigText}
                    aria-invalid={errors.strategyConfig ? true : undefined}
                    aria-describedby={`fuzz-strategy-config-help${errors.strategyConfig ? " fuzz-strategy-config-error" : ""}`}
                    onChange={(event) => {
                      setStrategyConfigText(event.target.value);
                      if (errors.strategyConfig) setErrors((current) => ({ ...current, strategyConfig: undefined }));
                    }}
                    placeholder="grammar_path=grammar.json"
                  />
                  <FieldDescription id="fuzz-strategy-config-help">Optional key=value pairs, one per line.</FieldDescription>
                  {errors.strategyConfig ? <FieldError id="fuzz-strategy-config-error">{errors.strategyConfig}</FieldError> : null}
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="fuzz-duration">Duration (hours)</FieldLabel>
                  <Input
                    id="fuzz-duration"
                    type="number"
                    min={1}
                    max={720}
                    step={1}
                    value={duration}
                    aria-invalid={errors.duration ? true : undefined}
                    aria-describedby={`fuzz-duration-help${errors.duration ? " fuzz-duration-error" : ""}`}
                    onChange={(event) => {
                      setDuration(event.target.value);
                      if (errors.duration) setErrors((current) => ({ ...current, duration: undefined }));
                    }}
                  />
                  <FieldDescription id="fuzz-duration-help">Optional whole number from 1 to 720 hours.</FieldDescription>
                  {errors.duration ? <FieldError id="fuzz-duration-error">{errors.duration}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="fuzz-system">Analysis workstation</FieldLabel>
                  <Select value={systemId || null} onValueChange={(value) => setSystemId(value ?? "")} disabled={systems.isLoading || systems.isError}>
                    <SelectTrigger id="fuzz-system" aria-label="analysis workstation" className="w-full" aria-describedby="fuzz-system-help"><SelectValue placeholder={systems.isLoading ? "Loading systems…" : "Metadata only"} /></SelectTrigger>
                    <SelectContent><SelectItem value={null}>Metadata only</SelectItem>{systemRows.map((system) => <SelectItem key={system.id} value={String(system.id)}>{system.name} · {system.host}</SelectItem>)}</SelectContent>
                  </Select>
                  <FieldDescription id="fuzz-system-help">Optional. Without a workstation this creates campaign metadata without launching a remote fuzzer.</FieldDescription>
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="fuzz-notes">Notes</FieldLabel>
                <Textarea id="fuzz-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
              </Field>
            </FieldGroup>
            {create.isError ? <Alert variant="destructive"><AlertTitle>Could not create fuzz campaign</AlertTitle><AlertDescription>{apiErrDetail(create.error)}</AlertDescription></Alert> : null}
          </div>
          <DialogFooter className="sticky bottom-0 z-10 m-0 shrink-0 rounded-none border-border bg-popover px-4 py-3">
            <Button type="button" variant="outline" onClick={onClose} disabled={create.isPending}>Cancel</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create campaign"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function VRFuzzCampaignsPage(props: ModulePageProps): JSX.Element {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <ConfiguredDataPage
        configKey="vr:fuzz-campaigns"
        {...props}
        onNewClick={() => setCreating(true)}
        detailBody={(row) => <FuzzCampaignDetail campaignId={String(row.id ?? "")} targetId={String(row.target_id ?? "")} campaignStatus={String(row.status ?? "")} />}
      />
      {creating ? <VRFuzzCampaignCreateDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}
