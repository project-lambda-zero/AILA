import type { JSX } from "react";
import { useState } from "react";

import { parseFinding, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { ForensicsFinding } from "../../../../api/forensics";
import { legalNextStates, useFindingWorkflowStates, useTransitionFinding } from "../../../../api/findingWorkflow";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";
import { WorkflowStateBadge } from "../../badges";
import { SuppressFindingForm } from "../forms";
import { CtlBtn, DataTable, DictPanel, H, KV } from "../panels";
import type { TableColumn } from "../panels";
import { TableWithDetail, detailCaption, queryState } from "./shared";
import type { TabProps } from "./shared";

/** Per-row workflow-transition control. Fetches the forensics-scoped state
 * machine once and only surfaces the buttons that map to a legal outbound
 * edge from the row's current `workflow_state`. Findings are derived rows
 * keyed by fingerprint, which is the `finding_id` the backend state machine
 * uses. Backend enforces operator+ role and re-validates the transition; a
 * 422 lands here as an inline error string rather than a modal. */
function ForensicsFindingTransition({ row }: { row: ForensicsFinding }): JSX.Element {
  const machineQ = useFindingWorkflowStates("forensics");
  const transitionM = useTransitionFinding();
  const current = row.workflow_state;
  const allowed = legalNextStates(machineQ.data, current);

  if (!row.fingerprint) {
    return (
      <div style={css("border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:3px;padding:10px 12px;font-size:var(--text-body,0.875rem);color:var(--text-muted);")}>
        No fingerprint on this row. Workflow transitions unavailable.
      </div>
    );
  }
  return (
    <div style={css("border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:3px;padding:11px 12px;display:flex;flex-direction:column;gap:8px;")}>
      <div style={css("display:flex;align-items:center;gap:9px;")}>
        <span style={css("font-size:var(--text-meta,0.75rem);font-weight:600;color:var(--text-muted);")}>
          Workflow transition
        </span>
        <span style={css("flex:1;")} />
        <WorkflowStateBadge value={current} />
      </div>
      {machineQ.isLoading ? (
        <QueryState loading />
      ) : machineQ.isError ? (
        <QueryState
          error={new Error(`Could not load workflow states: ${machineQ.error instanceof Error ? machineQ.error.message : "Request failed"}`)}
          onRetry={() => { void machineQ.refetch(); }}
        />
      ) : allowed.length === 0 ? (
        <div style={css("font-size:var(--text-body,0.875rem);color:var(--text-muted);")}>
          no valid transitions from {"\u201c" + current + "\u201d"}.
        </div>
      ) : (
        <div style={css("display:flex;flex-wrap:wrap;gap:6px;")}>
          {allowed.map((target) => (
            <CtlBtn
              key={target}
              label={target}
              ariaLabel={`Transition ${row.fingerprint} to ${target}`}
              tone="accent"
              disabled={transitionM.isPending}
              onClick={() => {
                if (transitionM.isPending) return;
                transitionM.mutate({
                  finding_id: row.fingerprint,
                  module_id: "forensics",
                  target_state: target,
                });
              }}
            />
          ))}
        </div>
      )}
      {transitionM.isSuccess ? (
        <div role="status" style={css("font-size:var(--text-body,0.875rem);color:" + H.mint + ";")}>Transition applied.</div>
      ) : null}
      {transitionM.isError ? (
        <div role="alert" style={css("font-size:var(--text-body,0.875rem);color:var(--status-err);")}>
          {"Transition failed: " + (transitionM.error instanceof Error ? transitionM.error.message : "Unknown error")}
        </div>
      ) : null}
    </div>
  );
}

const COLS: TableColumn<ForensicsFinding>[] = [
  { field: "artifact_type", label: "Type", width: 150 },
  { field: "executable", label: "Executable" },
  { field: "path", label: "Path" },
  { field: "name", label: "Name" },
  { field: "user", label: "User", width: 120 },
  {
    field: "suspicious_reasons",
    label: "Reasons",
    render: (r) => (r.suspicious_reasons.length ? r.suspicious_reasons.join(", ") : "Unavailable"),
  },
  {
    field: "workflow_state",
    label: "State",
    width: 140,
    render: (r) => <WorkflowStateBadge value={r.workflow_state} />,
  },
  {
    field: "occurrences",
    label: "Count",
    width: 70,
    numeric: true,
    render: (r) => String(r.occurrences),
  },
];

export function FindingsTab({ projectId }: TabProps): JSX.Element {
  const q = useForensicsQuery(projectId, ["findings"], `/forensics/projects/${projectId}/findings`, (raw) => parseRows(raw, parseFinding));
  const rows = q.data ?? [];
  const [sel, setSel] = useState<ForensicsFinding | null>(null);
  const [suppress, setSuppress] = useState<ForensicsFinding | null>(null);
  const state = queryState(q, "no suspicious findings.", "/findings", rows.length === 0);
  return (
    <>
      <TableWithDetail
        title="findings"
        tag={`${rows.length} rows`}
        table={
          state ?? (
            <DataTable
              rows={rows}
              columns={COLS}
              selected={sel}
              onSelect={(r) => setSel((c) => (c === r ? null : r))}
              rowActions={(r) => <CtlBtn label="Suppress" ariaLabel={`Suppress finding ${r.fingerprint || r.path || r.name || r.artifact_type}`} tone="warn" onClick={() => setSuppress(r)} />}
            />
          )
        }
        detail={sel}
        onClose={() => setSel(null)}
        detailRenderer={(row) => (
          <div style={css("padding:11px 13px;display:flex;flex-direction:column;gap:12px;")}>
            <KV
              entries={[
                ["fingerprint", row.fingerprint || "Unavailable"],
                ["artifact type", row.artifact_type || "Unavailable"],
                ["artifact family", row.artifact_family],
                ["source tool", row.source_tool],
                ["executable", row.executable ?? "Unavailable"],
                ["path", row.path ?? "Unavailable"],
                ["name", row.name ?? "Unavailable"],
                ["user", row.user ?? "Unavailable"],
                ["reasons", row.suspicious_reasons],
                ["last run", row.last_run],
                ["run count", row.run_count],
                ["occurrences", row.occurrences],
              ]}
            />
            <ForensicsFindingTransition row={row} />
            <div>
              <div style={detailCaption}>raw record</div>
              <DictPanel data={row.raw_record} />
            </div>
          </div>
        )}
      />
      {suppress ? <SuppressFindingForm projectId={projectId} row={suppress} onClose={() => setSuppress(null)} /> : null}
    </>
  );
}
