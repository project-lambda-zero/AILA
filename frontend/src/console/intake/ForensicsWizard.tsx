/** The forensics intake flow: configure -> readiness -> confirm. The backend
 * creates the project and runs a real readiness check before the confirm
 * summary; the operator never opens a case the backend did not clear. */

import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { Check } from "lucide-react";

import type { ApiError } from "../../api/client";
import { apiFetch } from "../../api/client";
import { fetchWorkerResult } from "../../api/workerJobs";
import type { TaskActionResponse } from "../../api/workerJobs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { IntakeWizardProps } from "../contract";
import { WizardShell } from "../wizards";
import type { WizardFieldIssue, WizardStepDef } from "../wizards";
import type { ForensicsCfg } from "./config";
import { INTAKE } from "./config";

interface FxReadiness {
  ready: boolean;
  system_name: string;
  analyzer_os: string;
  tools: Array<{ tool_name: string; required: boolean; status: string; version: string | null; message: string | null }>;
  message: string;
}

export function ForensicsWizard({ onBind }: { onBind: IntakeWizardProps["onBind"] }): JSX.Element {
  const cfg: ForensicsCfg = INTAKE.forensics;

  const [step, setStep] = useState<number>(0);
  const [kind, setKind] = useState<string | null>("disk_evidence");
  const [desc, setDesc] = useState<Record<string, string>>({ analyzer_os: "linux" });

  // Real system registry rows for the analyzer select, plus the live create +
  // readiness-check result. `fxBusy` gates the launch button; the readiness
  // stages come from the backend result, not a local animation.
  const [fxSystems, setFxSystems] = useState<Array<{ id: number; name: string; host: string; distro: string }>>([]);
  const [fxSystemsLoading, setFxSystemsLoading] = useState(true);
  const [fxSystemsError, setFxSystemsError] = useState<string | null>(null);
  const [fxSystemsReload, setFxSystemsReload] = useState(0);
  const [fxBusy, setFxBusy] = useState<boolean>(false);
  // The project this wizard created and the create request body it was
  // created from. Retry reuses it while that body is unchanged, so a failed
  // readiness check does not leave an abandoned project per attempt.
  const [fxProject, setFxProject] = useState<{ id: string; createBody: string } | null>(null);
  const fxProjectId = fxProject?.id ?? null;
  const [fxResult, setFxResult] = useState<FxReadiness | null>(null);
  const [fxError, setFxError] = useState<string | null>(null);
  const readinessAbort = useRef<AbortController | null>(null);

  useEffect(() => () => {
    readinessAbort.current?.abort();
  }, []);

  // The analyzer select needs real registered systems (the backend requires a
  // numeric system_id, not a display label). Retry keeps the current entries.
  useEffect(() => {
    let live = true;
    setFxSystemsLoading(true);
    setFxSystemsError(null);
    apiFetch<{ items?: Array<{ id: number; name: string; host: string; distro: string }> }>("/systems?page_size=100")
      .then((data) => {
        if (live) setFxSystems(data.items ?? []);
      })
      .catch((error: unknown) => {
        if (live) setFxSystemsError(error instanceof Error ? error.message : "Request failed");
      })
      .finally(() => {
        if (live) setFxSystemsLoading(false);
      });
    return () => {
      live = false;
    };
  }, [fxSystemsReload]);

  const setDescField = (name: string, value: string): void => {
    setDesc((d) => ({ ...d, [name]: value }));
  };

  const projectName = desc["project_name"] ?? "";
  const description = desc["description"] ?? "";
  const machineId = desc["analyzer_machine"] ?? "";
  const evdir = desc["evidence_directory"] ?? "";
  const analyzerOs = desc["analyzer_os"] ?? "linux";
  const currentKind = kind ?? "disk_evidence";
  const fxReady = projectName.trim() !== "" && machineId.trim() !== "" && evdir.trim() !== "";

  const activePk = cfg.projectKinds.find((p) => p.k === currentKind) ?? cfg.projectKinds[0];
  const activeOs = cfg.osKinds.find((o) => o.k === analyzerOs) ?? cfg.osKinds[0];

  const onCheck = (): void => {
    if (!fxReady || fxBusy) return;
    const systemId = Number(machineId);
    if (!Number.isFinite(systemId) || systemId <= 0) {
      setFxError("pick an analyzer machine first");
      return;
    }
    setFxBusy(true);
    setFxError(null);
    setStep(1);
    readinessAbort.current?.abort();
    const controller = new AbortController();
    readinessAbort.current = controller;
    // Real create, then a real readiness check. The readiness stages the
    // wizard used to animate are replaced by the backend's tool checks.
    // apiFetch already strips the {data:...} DataEnvelope, so read the
    // unwrapped object directly -- NOT `.data.id` / `.data`.
    const createBody = JSON.stringify({
      name: projectName,
      description,
      system_id: systemId,
      evidence_directory: evdir,
      analyzer_os: analyzerOs,
      project_kind: currentKind,
    });
    const existing = fxProject !== null && fxProject.createBody === createBody ? fxProject.id : null;
    const projectReady: Promise<string> =
      existing !== null
        ? Promise.resolve(existing)
        : apiFetch<{ id: string; name: string }>("/forensics/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: createBody,
            signal: controller.signal,
          }).then((created) => {
            setFxProject({ id: created.id, createBody });
            return created.id;
          });

    projectReady
      .then(async (projectId) => {
        const task = await apiFetch<TaskActionResponse>(`/forensics/projects/${projectId}/readiness-check`, { method: "POST", signal: controller.signal });
        const res = await fetchWorkerResult<FxReadiness>(task.task_id, { signal: controller.signal });
        setFxResult(res);
        // AC6: advance to confirm ONLY when the backend confirms the
        // analyzer is ready. A not-ready result keeps the operator on the
        // readiness step with the backend message surfaced as fxError and
        // Retry (WizardShell's error row) re-runs onCheck.
        if (res.ready) {
          setStep(2);
        } else {
          setFxError(res.message || "analyzer not ready");
          setStep(1);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setFxError(
          (err && typeof err === "object" && "message" in err
            ? String(/* SAFETY: err is the mutation rejection, an ApiError with a server message. */ (err as ApiError).message || "").slice(0, 400)
            : "") || "create failed",
        );
        // Stay on the readiness step so the shell's Retry rerun applies
        // without bouncing the operator back to the configure form.
        setStep(1);
      })
      .finally(() => {
        if (readinessAbort.current === controller) setFxBusy(false);
      });
  };
  const onConfirm = (): void => {
    if (!fxProjectId) return;
    // AC6: never open the case unless the backend confirmed readiness.
    if (fxResult?.ready !== true) return;
    onBind({ id: fxProjectId, title: projectName });
  };

  // Steps + issue lists that drive WizardShell. AC4: any disabled primary
  // is accompanied by a named field+reason list; no silent disables.
  const fxSteps: WizardStepDef[] = [
    { id: "configure", title: "configure evidence", purpose: "pick the analyzer machine, evidence directory, and project kind." },
    { id: "readiness", title: "check analyzer readiness", purpose: "the backend creates the project and confirms every required tool is online." },
    { id: "confirm", title: "confirm + open", purpose: "review the summary and open the case." },
  ];
  const machineNum = Number(machineId);
  const machineIsPositive = machineId.trim() !== "" && Number.isFinite(machineNum) && machineNum > 0;
  const fxIssues: WizardFieldIssue[] = [];
  if (step === 0) {
    if (projectName.trim() === "") fxIssues.push({ label: "project name", reason: "required", fieldId: "forensics-project-name" });
    if (evdir.trim() === "") fxIssues.push({ label: "evidence directory", reason: "required", fieldId: "forensics-evidence-directory" });
    if (machineId.trim() === "") {
      fxIssues.push({ label: "analyzer machine", reason: "pick a registered system", fieldId: "forensics-analyzer-machine" });
    } else if (!machineIsPositive) {
      fxIssues.push({ label: "analyzer machine", reason: "must be a positive number", fieldId: "forensics-analyzer-machine" });
    }
  } else if (step === 2 && fxResult?.ready !== true) {
    fxIssues.push({ label: "readiness", reason: "analyzer not ready" });
  }
  const fxCurrent = Math.max(0, Math.min(step, 2));

  return (
    <WizardShell
      heading={cfg.title}
      steps={fxSteps}
      current={fxCurrent}
      issues={fxIssues}
      onBack={(): void => setStep((s) => Math.max(0, s - 1))}
      onNext={onCheck}
      onFinish={onConfirm}
      nextLabel={"create & check \u25b8"}
      finishLabel={"open case \u25b8"}
      busy={fxBusy}
      error={step === 1 ? fxError : null}
      onRetry={onCheck}
      showPrimary={step !== 1}
    >
      {step === 0 && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="forensics-project-name">Project Name</FieldLabel>
            <Input
              id="forensics-project-name"
              value={projectName}
              onChange={(event): void => setDescField("project_name", event.target.value)}
              placeholder="Project name"
              className="font-mono text-sm"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="forensics-description">Description</FieldLabel>
            <Textarea
              id="forensics-description"
              value={description}
              onChange={(event): void => setDescField("description", event.target.value)}
              placeholder="Brief description of the investigation…"
              rows={3}
              className="resize-none text-sm"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="forensics-analyzer-machine">Analyzer Machine</FieldLabel>
            <Select value={machineId || null} onValueChange={(value) => setDescField("analyzer_machine", value ?? "")} disabled={fxSystemsLoading || fxSystemsError !== null}>
              <SelectTrigger id="forensics-analyzer-machine" aria-label="Analyzer Machine" className="w-full font-mono text-sm">
                <SelectValue placeholder="Select a system…" />
              </SelectTrigger>
              <SelectContent>
                {fxSystems.map((system) => (
                  <SelectItem key={system.id} value={String(system.id)}>
                    {system.name}{" · "}{system.distro || system.host}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fxSystemsLoading ? <FieldDescription role="status">Loading registered systems…</FieldDescription> : null}
            {fxSystemsError ? (
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center gap-2">
                  <span className="flex-1">Could not load analyzer systems: {fxSystemsError}. Your entries are preserved.</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => setFxSystemsReload((value) => value + 1)}>Retry loading systems</Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {!fxSystemsLoading && !fxSystemsError && fxSystems.length === 0 ? (
              <FieldDescription>No systems are registered. Add one on the Systems page first.</FieldDescription>
            ) : null}
          </Field>
          <FieldSet>
            <FieldLegend variant="label">Project Kind</FieldLegend>
            <RadioGroup aria-label="Project Kind" value={currentKind} onValueChange={(value) => setKind(value)} className="grid gap-2 sm:grid-cols-2">
              {cfg.projectKinds.map((projectKind) => {
                const selected = currentKind === projectKind.k;
                return (
                  <Card key={projectKind.k} size="sm" className={`gap-0 py-0 ${selected ? "bg-primary/5 ring-primary" : ""}`}>
                    <RadioGroupItem
                      value={projectKind.k}
                      aria-label={projectKind.l}
                      className="aspect-auto size-auto min-h-20 w-full flex-col items-start justify-center gap-1 rounded-lg border-0 bg-transparent p-3 text-left data-checked:bg-transparent data-checked:text-foreground"
                    >
                      <span data-selection-indicator aria-hidden="true" className="flex size-5 items-center justify-center rounded-full border border-current">{selected ? <Check className="size-4" /> : null}</span>
                      <span className={selected ? "text-sm text-primary" : "text-sm text-foreground"}>{projectKind.l}</span>
                      <span className="whitespace-normal text-sm text-muted-foreground">{projectKind.sub}</span>
                    </RadioGroupItem>
                  </Card>
                );
              })}
            </RadioGroup>
            <FieldDescription>{activePk?.l ?? ""}: {activePk?.explain ?? ""}</FieldDescription>
          </FieldSet>
          <FieldSet>
            <FieldLegend variant="label">Analyzer OS</FieldLegend>
            <RadioGroup aria-label="Analyzer OS" value={analyzerOs} onValueChange={(value) => setDescField("analyzer_os", value)} className="grid grid-cols-2 gap-2">
              {cfg.osKinds.map((osKind) => {
                const selected = analyzerOs === osKind.k;
                return (
                  <Card key={osKind.k} size="sm" className={`gap-0 py-0 ${selected ? "bg-primary/5 ring-primary" : ""}`}>
                    <RadioGroupItem
                      value={osKind.k}
                      aria-label={osKind.l}
                      className="aspect-auto size-auto min-h-12 w-full rounded-lg border-0 bg-transparent p-3 data-checked:bg-transparent data-checked:text-foreground"
                    >
                      <span className="flex items-center justify-center gap-2"><span data-selection-indicator aria-hidden="true" className="flex size-5 items-center justify-center rounded-full border border-current">{selected ? <Check className="size-4" /> : null}</span>{osKind.l}</span>
                    </RadioGroupItem>
                  </Card>
                );
              })}
            </RadioGroup>
            <FieldDescription>{activeOs?.explain ?? ""}</FieldDescription>
          </FieldSet>
          <Field>
            <FieldLabel htmlFor="forensics-evidence-directory">Evidence Directory</FieldLabel>
            <Input
              id="forensics-evidence-directory"
              value={evdir}
              onChange={(event): void => setDescField("evidence_directory", event.target.value)}
              placeholder="Absolute path on the analyzer"
              className="font-mono text-sm"
            />
          </Field>
        </FieldGroup>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-2">
          <div className="text-sm text-muted-foreground">
            {fxBusy ? `creating project + checking readiness on system ${machineId} — ${evdir}` : ""}
          </div>
          {fxError ? (
            <Alert variant="destructive">
              <AlertDescription>{fxError}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      )}

      {step === 2 && fxResult && (
        <div className="flex flex-col gap-2">
          <Card size="sm" className={fxResult.ready ? "gap-2 p-3 ring-primary" : "gap-2 p-3 ring-destructive"}>
            <div className={fxResult.ready ? "text-xs uppercase tracking-[0.14em] text-primary" : "text-xs uppercase tracking-[0.14em] text-destructive"}>
              {fxResult.ready ? "readiness passed · case ready" : "readiness failed — project created, fix the analyzer and re-check"}
            </div>
            <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-2 gap-y-1 text-sm">
              <dt className="text-muted-foreground">project</dt>
              <dd>{projectName}</dd>
              <dt className="text-muted-foreground">kind</dt>
              <dd>{activePk?.l ?? ""}</dd>
              <dt className="text-muted-foreground">analyzer</dt>
              <dd>{fxResult.system_name} · {activeOs?.l ?? ""}</dd>
              <dt className="text-muted-foreground">evidence</dt>
              <dd className="break-all">{evdir}</dd>
            </dl>
            {fxResult.message ? <div className="text-sm leading-relaxed text-muted-foreground">{fxResult.message}</div> : null}
          </Card>
          <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">tool checks</div>
          {fxResult.tools.map((tool) => {
            const ok = tool.status === "ok" || tool.status === "present" || tool.status === "available";
            const missing = tool.status === "missing" || tool.status === "absent";
            return (
              <Card key={tool.tool_name} size="sm" className="flex-row items-center gap-2 px-3 py-2">
                <span className={`size-2 shrink-0 rounded-sm ${ok ? "bg-primary" : missing ? "bg-destructive" : "bg-muted-foreground"}`} aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm text-foreground">{tool.tool_name}{tool.required ? "" : " (opt)"}</span>
                  <span className="text-sm text-muted-foreground">{tool.version || tool.message || ""}</span>
                </span>
                <Badge variant={ok ? "secondary" : missing ? "destructive" : "outline"}>{tool.status}</Badge>
              </Card>
            );
          })}
        </div>
      )}
    </WizardShell>
  );
}
