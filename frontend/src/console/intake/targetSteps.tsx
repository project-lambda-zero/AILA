/** The step bodies for the generic (vr / malware) intake wizard: kind grid,
 * registered-target picker with workspace filter, review form, and the
 * launch-stage animation list. */

import type { JSX } from "react";
import { Check, Plus } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { TargetRow } from "../../api/intake";
import { apiErrDetail } from "../../api/parse";
import { FieldHelp } from "../wizards";
import type { GenericCfg } from "./config";

export interface TargetStepsProps {
  cfg: GenericCfg;
  step: number;
  kind: string | null;
  kd: GenericCfg["kinds"][number] | null;
  hasInv: boolean;
  invKind: string;
  setInvKind: (k: string) => void;
  auto: boolean;
  setAuto: (fn: (a: boolean) => boolean) => void;
  budget: number;
  setBudget: (n: number) => void;
  question: string;
  setQuestion: (q: string) => void;
  targetId: string | null;
  targetName: string;
  targetLine: string;
  workspaceFilter: string;
  setWorkspaceFilter: (id: string) => void;
  workspaceRows: Array<{ id: string; name: string }>;
  targetsState: {
    isLoading: boolean;
    isError: boolean;
    error?: unknown;
    onRetry?: () => void;
    matches: TargetRow[];
  };
  onPickKind: (k: string) => void;
  onPickTarget: (t: TargetRow) => void;
  onRequestUpload?: () => void;
  launchError: string | null;
  stage: number;
}

export function TargetSteps(props: TargetStepsProps): JSX.Element {
  const {
    cfg, step, kd, hasInv, invKind, setInvKind, auto, setAuto, budget, setBudget,
    question, setQuestion, targetId, targetName, targetLine,
    workspaceFilter, setWorkspaceFilter, workspaceRows, targetsState,
    onPickKind, onPickTarget, onRequestUpload, launchError, stage,
  } = props;

  if (step === 0) {
    return (
      <div className="flex flex-col gap-3">
        {cfg.groups.map((group) => {
          const items = cfg.kinds.filter((kindDef) => kindDef.g === group[0]);
          return (
            <section key={group[0]} aria-label={group[1]}>
              <h3 className="mb-2 text-xs font-normal uppercase tracking-[0.16em] text-muted-foreground">{group[1]}</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((kindDef) => (
                  <Card key={kindDef.k} size="sm" className="gap-0 py-0">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto min-h-12 justify-start whitespace-normal px-3 py-2 text-left font-mono text-[13px]"
                      onClick={(): void => onPickKind(kindDef.k)}
                    >
                      {kindDef.l}
                    </Button>
                  </Card>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  if (step === 1 && kd !== null) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            <span className="text-primary">kind ·</span> {kd.l}
          </span>
          <span className="min-w-2 flex-1" />
          {workspaceRows.length > 0 && (
            <Select
              value={workspaceFilter || "__all_workspaces__"}
              onValueChange={(value) => setWorkspaceFilter(value === null || value === "__all_workspaces__" ? "" : value)}
            >
              <SelectTrigger aria-label="filter by workspace" title="filter by workspace" className="font-mono text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all_workspaces__">all workspaces</SelectItem>
                {workspaceRows.map((workspace) => (
                  <SelectItem key={workspace.id} value={workspace.id}>{workspace.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {onRequestUpload && (
            <Button
              type="button"
              variant="outline"
              className="min-h-8 font-mono text-[13px] uppercase"
              onClick={onRequestUpload}
              title="close and open the upload window"
            >
              <Plus aria-hidden="true" />
              upload new target
            </Button>
          )}
        </div>
        {targetsState.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-6 text-[13px] text-muted-foreground">
            <Spinner aria-label="loading targets" />
            <span>loading targets…</span>
          </div>
        ) : targetsState.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not load targets</AlertTitle>
            <AlertDescription>{apiErrDetail(targetsState.error)}</AlertDescription>
            {targetsState.onRetry ? <Button type="button" variant="outline" size="sm" onClick={targetsState.onRetry}>Retry targets</Button> : null}
          </Alert>
        ) : targetsState.matches.length === 0 ? (
          <Card size="sm" className="p-6 text-center text-[13px] leading-relaxed text-muted-foreground">
            no {kd.l} targets yet.
            {onRequestUpload ? " use “upload new target” above to create one." : ""}
          </Card>
        ) : (
          <div className="flex max-h-[340px] flex-col gap-1 overflow-auto">
            {targetsState.matches.map((target) => {
              const selected = target.id === targetId;
              return (
                <Card key={target.id} size="sm" className={`gap-0 py-0 ${selected ? "ring-primary" : ""}`}>
                  <Button
                    type="button"
                    variant={selected ? "secondary" : "ghost"}
                    className="h-auto min-h-12 w-full justify-start gap-2 whitespace-normal px-3 py-2 text-left font-mono text-[13px]"
                    aria-pressed={selected}
                    onClick={(): void => onPickTarget(target)}
                  >
                    <span className={`size-1.5 shrink-0 rounded-sm ${selected ? "bg-primary" : "bg-muted-foreground"}`} aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate text-foreground">{target.display_name}</span>
                      <span className="text-xs tracking-wide text-muted-foreground">
                        {target.workspace_name ?? target.workspace_id ?? ""}
                        {target.analysis_state ? ` · ${target.analysis_state}` : ""}
                      </span>
                      {target.analysis_state?.toLowerCase() === "failed" && target.analysis_state_message?.trim() ? (
                        <span
                          data-testid="intake-target-failure-reason"
                          className="max-h-[66px] overflow-auto whitespace-pre-wrap break-words text-[13px] leading-snug text-destructive"
                        >
                          {target.analysis_state_message}
                        </span>
                      ) : null}
                    </span>
                    <Badge variant="outline">{target.kind}</Badge>
                  </Button>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (step === 2) {
    return (
      <FieldGroup>
        <Card size="sm" className="gap-1 p-3">
          <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">target</div>
          <div className="text-[13px] text-foreground">
            {kd?.l ?? "—"} <span className="text-muted-foreground">·</span> {targetLine}
          </div>
        </Card>
        <Field>
          <FieldLabel htmlFor="initial-question">initial question</FieldLabel>
          <Textarea
            id="initial-question"
            value={question}
            onChange={(event): void => setQuestion(event.target.value)}
            placeholder="what should AILA find? e.g. memory-safety bugs reachable pre-auth"
            rows={2}
            className="resize-none text-[13px]"
          />
        </Field>
        {hasInv && (
          <FieldSet>
            <FieldLegend variant="label">investigation kind</FieldLegend>
            <RadioGroup
              aria-label="investigation kind"
              value={invKind}
              onValueChange={(value) => setInvKind(value)}
              className="flex flex-wrap gap-3"
            >
              {cfg.invKinds.map((kindOption) => (
                <Field key={kindOption} orientation="horizontal" className="w-auto">
                  <RadioGroupItem id={`inv-kind-${kindOption}`} value={kindOption} aria-label={kindOption} />
                  <FieldLabel htmlFor={`inv-kind-${kindOption}`} className="font-mono text-xs font-normal normal-case">
                    {kindOption}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
          </FieldSet>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Field orientation="horizontal" className="w-auto">
            <Checkbox
              id="auto-pilot"
              aria-label="auto-pilot"
              checked={auto}
              onCheckedChange={(checked) => setAuto(() => checked)}
            />
            <FieldLabel htmlFor="auto-pilot" className="font-mono text-[13px] font-normal uppercase">auto-pilot</FieldLabel>
            <Badge variant={auto ? "default" : "secondary"}>{auto ? "on" : "off"}</Badge>
            <FieldHelp text="auto-pilot lets AILA plan and run turns without asking for confirmation each step. turn off to step through every turn manually." />
          </Field>
          <Field orientation="horizontal" className="w-auto">
            <FieldLabel htmlFor="budget-usd" className="font-mono text-xs font-normal uppercase text-muted-foreground">budget usd</FieldLabel>
            <Input
              id="budget-usd"
              aria-label="budget usd"
              type="number"
              value={String(budget)}
              onChange={(event): void => {
                const value = Number(event.target.value);
                setBudget(Number.isFinite(value) ? value : 0);
              }}
              className="w-24 font-mono text-[13px]"
            />
            <FieldHelp text="hard ceiling for LLM spend on this investigation in USD. defaults to 50; edit before launching to override." />
          </Field>
        </div>
      </FieldGroup>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-[13px] tracking-wide text-muted-foreground">
        {`creating investigation · ${targetName || kd?.l || ""}`}
      </div>
      {launchError ? (
        <Alert variant="destructive">
          <AlertDescription className="whitespace-pre-wrap break-words">{launchError}</AlertDescription>
        </Alert>
      ) : null}
      {cfg.stages.map((stageDef, index) => {
        const done = stage > index;
        const running = stage === index;
        const status = done ? "done" : running ? "running" : "pending";
        return (
          <Card key={stageDef[0]} size="sm" className="flex-row items-center gap-2 px-3 py-2">
            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
              {done ? <Check className="size-4 text-primary" /> : running ? <Spinner /> : <span className="size-3 rounded-full border border-border" />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={done || running ? "text-[13px] text-foreground" : "text-[13px] text-muted-foreground"}>
                {stageDef[0].replace(/_/g, " ")}
              </span>
              <span className="text-[13px] text-muted-foreground">{stageDef[1]}</span>
            </span>
            <Badge variant={done ? "secondary" : running ? "default" : "outline"}>{status}</Badge>
          </Card>
        );
      })}
    </div>
  );
}
