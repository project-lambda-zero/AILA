/**
 * `admin:cost` estimates segment: team-history pre-scan cost estimates and
 * LLM-assisted human-equivalent estimates for completed runs. The backend
 * derives team scope from authentication; neither form accepts a team id.
 */
import { useState } from "react";
import type { FormEvent, JSX } from "react";

import { useCostEstimate, useHumanCostEstimate } from "../../../api/cost";
import { Panel } from "../../ui";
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
    <div className="cost-stack">
      <Panel title="Pre-scan cost estimate">
        <p className="cost-note">
          Estimate spend from the authenticated team&apos;s historical task-type averages. Task types
          without history use the configured worst-case token and pricing fallback.
        </p>
        <form onSubmit={submitScanEstimate}>
          <div className="cost-filter-grid">
            <label className="cost-field">
              <span>Pre-scan target count</span>
              <input
                className="cost-input"
                type="number"
                min="1"
                max="1000000"
                step="1"
                required
                value={scanTargetCount}
                onChange={(event) => setScanTargetCount(event.target.value)}
              />
            </label>
            <label className="cost-field">
              <span>Task types</span>
              <input
                className="cost-input"
                type="text"
                required
                maxLength={2100}
                placeholder="vr.static_analysis, malware.triage"
                value={scanTaskTypes}
                onChange={(event) => setScanTaskTypes(event.target.value)}
              />
            </label>
          </div>
          <div className="cost-filter-actions">
            <button className="cost-button cost-button--primary" type="submit" disabled={scanEstimate.isPending}>
              {scanEstimate.isPending ? "Estimating…" : "Estimate pre-scan cost"}
            </button>
            <span className="cost-note cost-note--metadata">Comma-separated task types; at most 20.</span>
          </div>
        </form>
        {scanEstimate.isError ? (
          <p className="cost-error" role="alert">{apiErrMessage(scanEstimate.error)}</p>
        ) : null}
        {scanEstimate.data ? (
          <div className="cost-stack" aria-live="polite">
            <div className="cost-stat-grid">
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
            <div className="cost-table-region" role="region" aria-label="Pre-scan estimate breakdown" tabIndex={0}>
              <table className="cost-table">
                <caption className="ui-sr-only">Estimated cost basis by task type</caption>
                <thead>
                  <tr>
                    <th scope="col">Task type</th>
                    <th scope="col">Basis</th>
                    <th scope="col" className="cost-numeric">Average cost / call</th>
                    <th scope="col" className="cost-numeric">Historical samples</th>
                  </tr>
                </thead>
                <tbody>
                  {scanEstimate.data.breakdown.map((item) => (
                    <tr key={item.task_type}>
                      <th scope="row">{item.task_type}</th>
                      <td>{item.sample_count > 0 ? "Historical average" : "Worst-case fallback"}</td>
                      <td className="cost-numeric">{fmtUsd(item.avg_cost_usd)}</td>
                      <td className="cost-numeric">{fmtInt(item.sample_count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Panel>

      <Panel title="Completed-run human cost">
        <p className="cost-note">
          Estimate the manual effort equivalent for a completed run with recorded LLM costs. Saving the
          result refreshes ROI so it can be compared with actual platform spend.
        </p>
        <form onSubmit={submitHumanEstimate}>
          <div className="cost-filter-grid">
            <label className="cost-field">
              <span>Completed run ID</span>
              <input
                className="cost-input"
                type="text"
                required
                maxLength={128}
                value={runId}
                onChange={(event) => setRunId(event.target.value)}
              />
            </label>
            <label className="cost-field">
              <span>Completed-run target count</span>
              <input
                className="cost-input"
                type="number"
                min="1"
                max="1000000"
                step="1"
                required
                value={runTargetCount}
                onChange={(event) => setRunTargetCount(event.target.value)}
              />
            </label>
            <label className="cost-field">
              <span>Finding count</span>
              <input
                className="cost-input"
                type="number"
                min="0"
                max="1000000"
                step="1"
                required
                value={findingCount}
                onChange={(event) => setFindingCount(event.target.value)}
              />
            </label>
            <label className="cost-field">
              <span>Task types performed</span>
              <input
                className="cost-input"
                type="text"
                required
                placeholder="vr.static_analysis, vr.dynamic_analysis"
                value={runTaskTypes}
                onChange={(event) => setRunTaskTypes(event.target.value)}
              />
            </label>
            <label className="cost-field">
              <span>Scan duration (minutes)</span>
              <input
                className="cost-input"
                type="number"
                min="0"
                max="10080"
                step="any"
                required
                value={durationMinutes}
                onChange={(event) => setDurationMinutes(event.target.value)}
              />
            </label>
          </div>
          <div className="cost-filter-actions">
            <button className="cost-button cost-button--primary" type="submit" disabled={humanEstimate.isPending}>
              {humanEstimate.isPending ? "Estimating…" : "Estimate human cost"}
            </button>
            <span className="cost-note cost-note--metadata">The run must be complete and belong to your team.</span>
          </div>
        </form>
        {humanEstimate.isError ? (
          <p className="cost-error" role="alert">{apiErrMessage(humanEstimate.error)}</p>
        ) : null}
        {humanEstimate.data ? (
          <div className="cost-stack" aria-live="polite">
            <div className="cost-stat-grid">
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
              <h3>Reasoning</h3>
              <p className="cost-note">{humanEstimate.data.reasoning}</p>
            </div>
            <div className="cost-inline-actions">
              <button className="cost-button" type="button" onClick={props.onViewRoi}>
                View ROI overview
              </button>
            </div>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
