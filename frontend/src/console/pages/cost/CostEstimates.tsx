/**
 * `admin:cost` estimates segment: team-history pre-scan cost estimates and
 * LLM-assisted human-equivalent estimates for completed runs. The backend
 * derives team scope from authentication; neither form accepts a team id.
 */
import { useState } from "react";
import type { FormEvent, JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useCostEstimate, useHumanCostEstimate } from "../../../api/cost";
import { StatCard, apiErrMessage, fmtInt, fmtUsd } from "./kit";

export interface CostEstimatesProps {
  onViewRoi: () => void;
}

export default function CostEstimates(props: CostEstimatesProps): JSX.Element {
  const [scanTargetCount, setScanTargetCount] = useState("1");
  const [scanTaskTypes, setScanTaskTypes] = useState("");
  const [runId, setRunId] = useState("");
  const [runTargetCount, setRunTargetCount] = useState("1");
  const [findingCount, setFindingCount] = useState("0");
  const [runTaskTypes, setRunTaskTypes] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("0");

  const scanEstimate = useCostEstimate();
  const humanEstimate = useHumanCostEstimate();

  const submitScanEstimate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    scanEstimate.mutate({
      target_count: Number(scanTargetCount),
      task_types: scanTaskTypes.split(",").map((value) => value.trim()).filter(Boolean),
    });
  };

  const submitHumanEstimate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    humanEstimate.mutate({
      run_id: runId.trim(),
      target_count: Number(runTargetCount),
      finding_count: Number(findingCount),
      task_types_performed: runTaskTypes.split(",").map((value) => value.trim()).filter(Boolean),
      scan_duration_minutes: Number(durationMinutes),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      <Card>
        <CardHeader>
          <CardTitle>Pre-scan cost estimate</CardTitle>
          <CardDescription>
            Estimate spend from the authenticated team&apos;s historical task-type averages. Task types
            without history use the configured worst-case token and pricing fallback.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={submitScanEstimate} className="flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-scan-targets">Pre-scan target count</Label>
                <Input
                  id="estimate-scan-targets"
                  type="number"
                  min="1"
                  max="1000000"
                  step="1"
                  required
                  value={scanTargetCount}
                  onChange={(event) => setScanTargetCount(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-scan-task-types">Task types</Label>
                <Input
                  id="estimate-scan-task-types"
                  type="text"
                  required
                  maxLength={2100}
                  placeholder="vr.static_analysis, malware.triage"
                  value={scanTaskTypes}
                  onChange={(event) => setScanTaskTypes(event.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={scanEstimate.isPending}>
                {scanEstimate.isPending ? <Spinner aria-hidden="true" /> : null}
                {scanEstimate.isPending ? "Estimating…" : "Estimate pre-scan cost"}
              </Button>
              <span className="text-sm text-muted-foreground">Comma-separated task types; at most 20.</span>
            </div>
          </form>
          {scanEstimate.isError ? (
            <Alert variant="destructive"><AlertDescription>{apiErrMessage(scanEstimate.error)}</AlertDescription></Alert>
          ) : null}
          {scanEstimate.data ? (
            <div className="flex flex-col gap-3" aria-live="polite">
              <div className="flex flex-wrap gap-3">
                <StatCard
                  label="Estimated LLM cost"
                  value={fmtUsd(scanEstimate.data.estimated_cost_usd)}
                  tone="accent"
                  sub={`${fmtInt(Number(scanTargetCount))} targets`}
                />
                <StatCard
                  label="Estimate confidence"
                  value={scanEstimate.data.confidence === "worst_case" ? "Worst case" : "Historical"}
                  tone={scanEstimate.data.confidence === "worst_case" ? "warn" : "ok"}
                  sub={scanEstimate.data.confidence === "worst_case"
                    ? "At least one task type has no team history"
                    : "Based only on team history"}
                />
              </div>
              <div role="region" aria-label="Pre-scan estimate breakdown" tabIndex={0} className="max-w-full overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableCaption className="sr-only">Estimated cost basis by task type</TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">Task type</TableHead>
                      <TableHead scope="col">Basis</TableHead>
                      <TableHead scope="col" className="text-right">Average cost / call</TableHead>
                      <TableHead scope="col" className="text-right">Historical samples</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {scanEstimate.data.breakdown.map((item) => (
                      <TableRow key={item.task_type}>
                        <TableCell className="font-medium">{item.task_type}</TableCell>
                        <TableCell>{item.sample_count > 0 ? "Historical average" : "Worst-case fallback"}</TableCell>
                        <TableCell className="text-right">{fmtUsd(item.avg_cost_usd)}</TableCell>
                        <TableCell className="text-right">{fmtInt(item.sample_count)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Completed-run human cost</CardTitle>
          <CardDescription>
            Estimate the manual effort equivalent for a completed run with recorded LLM costs. Saving the
            result refreshes ROI so it can be compared with actual platform spend.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={submitHumanEstimate} className="flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-run-id">Completed run ID</Label>
                <Input id="estimate-run-id" type="text" required maxLength={128} value={runId} onChange={(event) => setRunId(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-run-targets">Completed-run target count</Label>
                <Input id="estimate-run-targets" type="number" min="1" max="1000000" step="1" required value={runTargetCount} onChange={(event) => setRunTargetCount(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-finding-count">Finding count</Label>
                <Input id="estimate-finding-count" type="number" min="0" max="1000000" step="1" required value={findingCount} onChange={(event) => setFindingCount(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-run-task-types">Task types performed</Label>
                <Input id="estimate-run-task-types" type="text" required placeholder="vr.static_analysis, vr.dynamic_analysis" value={runTaskTypes} onChange={(event) => setRunTaskTypes(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="estimate-duration">Scan duration (minutes)</Label>
                <Input id="estimate-duration" type="number" min="0" max="10080" step="any" required value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={humanEstimate.isPending}>
                {humanEstimate.isPending ? <Spinner aria-hidden="true" /> : null}
                {humanEstimate.isPending ? "Estimating…" : "Estimate human cost"}
              </Button>
              <span className="text-sm text-muted-foreground">The run must be complete and belong to your team.</span>
            </div>
          </form>
          {humanEstimate.isError ? (
            <Alert variant="destructive"><AlertDescription>{apiErrMessage(humanEstimate.error)}</AlertDescription></Alert>
          ) : null}
          {humanEstimate.data ? (
            <div className="flex flex-col gap-3" aria-live="polite">
              <div className="flex flex-wrap gap-3">
                <StatCard
                  label="Human-equivalent cost"
                  value={fmtUsd(humanEstimate.data.human_cost_usd)}
                  sub={`${humanEstimate.data.estimated_hours.toFixed(2)} estimated hours`}
                />
                <StatCard
                  label="Estimate confidence"
                  value={humanEstimate.data.confidence}
                  tone={humanEstimate.data.confidence === "low" ? "warn" : "ok"}
                />
              </div>
              <div>
                <h3 className="m-0 text-sm font-medium">Reasoning</h3>
                <p className="mb-0 text-sm text-muted-foreground">{humanEstimate.data.reasoning}</p>
              </div>
              <div><Button type="button" variant="outline" onClick={props.onViewRoi}>View ROI overview</Button></div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
