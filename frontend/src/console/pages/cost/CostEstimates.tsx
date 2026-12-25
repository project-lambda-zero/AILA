/**
 * Cost page -- estimates segment. Both forms map directly to the existing
 * /cost/estimate and /cost/estimate-human contracts; only validated backend
 * responses are rendered as dollar amounts.
 */
import { useState } from "react";
import type { FormEvent, JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";

import { useCostConfig, useCostEstimate, useHumanCostEstimate } from "../../../api/cost";
import { apiErrMessage, fmtInt, fmtUsd } from "./kit";

export default function CostEstimates(): JSX.Element {
  const machine = useCostEstimate();
  const human = useHumanCostEstimate();
  const config = useCostConfig();

  const [machineTargets, setMachineTargets] = useState("1");
  const [machineTaskText, setMachineTaskText] = useState("vulnerability.scan");
  const [runId, setRunId] = useState("");
  const [humanTargets, setHumanTargets] = useState("1");
  const [findingCount, setFindingCount] = useState("0");
  const [humanTaskText, setHumanTaskText] = useState("vulnerability.scan");
  const [durationMinutes, setDurationMinutes] = useState("60");

  const machineTasks = machineTaskText.split(",").map((item) => item.trim()).filter(Boolean);
  const humanTasks = humanTaskText.split(",").map((item) => item.trim()).filter(Boolean);
  const machineTargetCount = Number(machineTargets);
  const humanTargetCount = Number(humanTargets);
  const findings = Number(findingCount);
  const duration = Number(durationMinutes);
  const machineValid = Number.isInteger(machineTargetCount)
    && machineTargetCount >= 1
    && machineTargetCount <= 1_000_000
    && machineTasks.length >= 1
    && machineTasks.length <= 20
    && machineTasks.every((item) => item.length <= 100);
  const humanValid = runId.trim().length >= 1
    && runId.trim().length <= 128
    && Number.isInteger(humanTargetCount)
    && humanTargetCount >= 1
    && humanTargetCount <= 1_000_000
    && Number.isInteger(findings)
    && findings >= 0
    && findings <= 1_000_000
    && humanTasks.length >= 1
    && humanTasks.length <= 50
    && Number.isFinite(duration)
    && duration >= 0
    && duration <= 10_080;

  const fallbackTokens = config.data?.find(
    (row) => row.key === "llm_cost_estimate_fallback_max_tokens",
  )?.effective_value;
  const fallbackPrice = config.data?.find(
    (row) => row.key === "llm_cost_estimate_fallback_price_per_1k",
  )?.effective_value;

  const submitMachine = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!machineValid || machine.isPending) return;
    machine.mutate({ target_count: machineTargetCount, task_types: machineTasks });
  };

  const submitHuman = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!humanValid || human.isPending) return;
    human.mutate({
      run_id: runId.trim(),
      target_count: humanTargetCount,
      finding_count: findings,
      task_types_performed: humanTasks,
      scan_duration_minutes: duration,
    });
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 items-start gap-4 overflow-auto p-1 xl:grid-cols-2">
      <Card size="sm" className="min-w-0">
        <CardHeader>
          <CardTitle>machine estimate · pre-scan</CardTitle>
          <CardDescription>
            Team-scoped configured-price history, projected across the requested targets.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <section aria-label="machine estimate assumptions" className="rounded-md border border-border bg-muted/30 p-3 text-[13px]">
            <h3 className="font-medium text-foreground">model &amp; token assumptions</h3>
            <p className="mt-1 text-muted-foreground">
              Historical rows use their configured model prices. Task types without history use the platform fallback below; this endpoint has no model override.
            </p>
            {config.isLoading ? (
              <div className="mt-2 flex items-center gap-2 text-muted-foreground" role="status">
                <Spinner aria-hidden="true" /> loading fallback assumptions…
              </div>
            ) : config.error ? (
              <p className="mt-2 text-destructive" role="alert">
                Fallback assumptions unavailable: {apiErrMessage(config.error)}
              </p>
            ) : (
              <dl className="mt-2 grid grid-cols-[minmax(150px,auto)_1fr] gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">fallback max tokens</dt>
                <dd className="font-mono">{fallbackTokens ?? "not returned"}</dd>
                <dt className="text-muted-foreground">fallback USD / 1K tokens</dt>
                <dd className="font-mono">{fallbackPrice ?? "not returned"}</dd>
              </dl>
            )}
          </section>

          <form className="flex flex-col gap-3" onSubmit={submitMachine}>
            <div className="grid gap-2">
              <Label htmlFor="machine-target-count">target count</Label>
              <Input
                id="machine-target-count"
                type="number"
                min={1}
                max={1_000_000}
                step={1}
                required
                value={machineTargets}
                onChange={(event) => setMachineTargets(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="machine-task-types">task types · comma separated</Label>
              <Input
                id="machine-task-types"
                required
                value={machineTaskText}
                onChange={(event) => setMachineTaskText(event.target.value)}
                aria-describedby="machine-task-types-help"
              />
              <p id="machine-task-types-help" className="text-xs text-muted-foreground">
                1–20 exact task_type values, each at most 100 characters.
              </p>
            </div>
            <Button type="submit" disabled={!machineValid || machine.isPending} className="self-start">
              {machine.isPending ? <Spinner aria-hidden="true" /> : null}
              {machine.isPending ? "estimating…" : "estimate machine cost"}
            </Button>
          </form>

          {machine.error ? (
            <Alert variant="destructive">
              <AlertTitle>Machine estimate failed</AlertTitle>
              <AlertDescription>{apiErrMessage(machine.error)}</AlertDescription>
            </Alert>
          ) : null}
          {machine.data ? (
            <section aria-label="machine estimate result" className="rounded-md border border-primary/40 bg-primary/5 p-3" aria-live="polite">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">estimated machine cost</span>
                <Badge variant={machine.data.confidence === "worst_case" ? "destructive" : "secondary"}>
                  {machine.data.confidence === "worst_case" ? "worst case" : "historical"}
                </Badge>
              </div>
              <div className="mt-1 text-2xl text-primary">{fmtUsd(machine.data.estimated_cost_usd)}</div>
              <ul className="mt-3 flex flex-col gap-2">
                {machine.data.breakdown.map((row, index) => (
                  <li key={`${row.task_type}-${index}`} className="border-t border-border pt-2 text-[13px]">
                    <div className="font-mono text-foreground">{row.task_type}</div>
                    <div className="text-muted-foreground">
                      {fmtUsd(row.avg_cost_usd)} average / target · {row.sample_count === 0
                        ? "configured fallback; no history"
                        : `${fmtInt(row.sample_count)} configured-price samples`}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </CardContent>
      </Card>

      <Card size="sm" className="min-w-0">
        <CardHeader>
          <CardTitle>human equivalent · completed scan</CardTitle>
          <CardDescription>
            Estimates manual effort from a completed run and writes the result into that run&apos;s ROI data.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <section aria-label="human estimate assumptions" className="rounded-md border border-border bg-muted/30 p-3 text-[13px] text-muted-foreground">
            <h3 className="font-medium text-foreground">work &amp; duration assumptions</h3>
            <p className="mt-1">
              Supply the actual target and finding counts, task types performed, and scan duration. The backend estimates hours and applies the configured human consultant hourly rate.
            </p>
          </section>

          <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={submitHuman}>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="human-run-id">completed run ID</Label>
              <Input
                id="human-run-id"
                required
                maxLength={128}
                value={runId}
                onChange={(event) => setRunId(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="human-target-count">target count</Label>
              <Input
                id="human-target-count"
                type="number"
                min={1}
                max={1_000_000}
                step={1}
                required
                value={humanTargets}
                onChange={(event) => setHumanTargets(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="human-finding-count">finding count</Label>
              <Input
                id="human-finding-count"
                type="number"
                min={0}
                max={1_000_000}
                step={1}
                required
                value={findingCount}
                onChange={(event) => setFindingCount(event.target.value)}
              />
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="human-task-types">task types performed · comma separated</Label>
              <Input
                id="human-task-types"
                required
                value={humanTaskText}
                onChange={(event) => setHumanTaskText(event.target.value)}
                aria-describedby="human-task-types-help"
              />
              <p id="human-task-types-help" className="text-xs text-muted-foreground">
                1–50 exact task_type values performed by the run.
              </p>
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="human-duration">scan duration · minutes</Label>
              <Input
                id="human-duration"
                type="number"
                min={0}
                max={10_080}
                step="any"
                required
                value={durationMinutes}
                onChange={(event) => setDurationMinutes(event.target.value)}
              />
            </div>
            <Button type="submit" disabled={!humanValid || human.isPending} className="self-start sm:col-span-2 sm:justify-self-start">
              {human.isPending ? <Spinner aria-hidden="true" /> : null}
              {human.isPending ? "estimating…" : "estimate human cost"}
            </Button>
          </form>

          {human.error ? (
            <Alert variant="destructive">
              <AlertTitle>Human estimate failed</AlertTitle>
              <AlertDescription>{apiErrMessage(human.error)}</AlertDescription>
            </Alert>
          ) : null}
          {human.data ? (
            <section aria-label="human estimate result" className="rounded-md border border-primary/40 bg-primary/5 p-3" aria-live="polite">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">human-equivalent result</span>
                <Badge variant="secondary">{human.data.confidence} confidence</Badge>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs text-muted-foreground">estimated hours</div>
                  <div className="text-xl text-primary">{human.data.estimated_hours.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">human cost</div>
                  <div className="text-xl text-primary">{fmtUsd(human.data.human_cost_usd)}</div>
                </div>
              </div>
              <p className="mt-3 whitespace-pre-wrap border-t border-border pt-2 text-[13px] text-muted-foreground">
                {human.data.reasoning}
              </p>
            </section>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
