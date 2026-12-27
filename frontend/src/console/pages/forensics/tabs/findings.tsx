import type { JSX } from "react";
import { useState } from "react";

import { RAW_DIRECTORY_KIND, parseFinding, parseRows, useDiskImages, useForensicsQuery } from "../../../../api/forensics";
import type { ForensicsFinding, ProjectSummary } from "../../../../api/forensics";
import { legalNextStates, useFindingWorkflowStates, useTransitionFinding } from "../../../../api/findingWorkflow";
import { WorkflowStateBadge } from "../../badges";
import { FindingWorkflowHistory } from "../../FindingWorkflowHistory";
import { ArrowRight } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { SuppressFindingForm } from "../forms";
import { CtlBtn, DataTable, DictPanel, KV, renderValue, rowRecordId } from "../panels";
import type { TableColumn } from "../panels";
import { ExtractBtn, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

/** A value the analyzer can address inside a disk image: a non-empty path
 * containing a separator. Bare names (for example a prefetch program name)
 * cannot identify a file, so they are not offered for extraction. */
function extractablePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t !== "" && /[\\/]/.test(t) ? t : null;
}

/** Path behind a finding's `executable`, following the backend precedence
 * (`executable`, then `command`, then `image_path`). A `command` line names no
 * file, so it yields null. */
function executableSourcePath(raw: Record<string, unknown>): string | null {
  if (raw.executable) return typeof raw.executable === "string" ? raw.executable : null;
  if (raw.command) return null;
  return typeof raw.image_path === "string" ? raw.image_path : null;
}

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
      <Alert className="forensics-workflow-note" role="status">
        <AlertDescription>no fingerprint on this row; workflow transitions unavailable.</AlertDescription>
      </Alert>
    );
  }
  return (
    <div className="forensics-workflow-panel">
      <div className="forensics-workflow-heading">
        <span className="forensics-detail-caption">workflow transition</span>
        <span className="forensics-panel-spacer" />
        <WorkflowStateBadge value={current} />
      </div>
      {machineQ.isLoading ? (
        <div className="forensics-workflow-message flex items-center gap-2" role="status">
          <Spinner aria-hidden="true" />
          <span>loading state machine …</span>
        </div>
      ) : allowed.length === 0 ? (
        <Empty className="forensics-workflow-message min-h-12 border-0 p-2">
          <EmptyHeader>
            <EmptyTitle>no valid transitions from {"\u201c" + current + "\u201d"}.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="forensics-workflow-actions">
          {allowed.map((target) => (
            <CtlBtn
              key={target}
              label={<><ArrowRight aria-hidden="true" />{target}</>}
              ariaLabel={`→ ${target}`}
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
        <Alert className="forensics-workflow-message tone-ok" role="status" aria-live="polite">
          <AlertDescription>transition applied.</AlertDescription>
        </Alert>
      ) : null}
      {transitionM.isError ? (
        <Alert variant="destructive" className="forensics-workflow-message tone-err">
          <AlertDescription>
            {"transition failed: " + (transitionM.error instanceof Error ? transitionM.error.message : "request failed")}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

const COLS: TableColumn<ForensicsFinding>[] = [
  { field: "artifact_type", label: "type", width: 150 },
  { field: "executable", label: "executable" },
  { field: "path", label: "path" },
  { field: "name", label: "name" },
  { field: "user", label: "user", width: 120 },
  {
    field: "suspicious_reasons",
    label: "reasons",
    sortValue: (r) => r.suspicious_reasons.join(", "),
    render: (r) => (r.suspicious_reasons.length ? r.suspicious_reasons.join(", ") : renderValue(null)),
  },
  {
    field: "workflow_state",
    label: "state",
    width: 140,
    render: (r) => <WorkflowStateBadge value={r.workflow_state} />,
  },
  {
    field: "occurrences",
    label: "count",
    width: 70,
    numeric: true,
    render: (r) => String(r.occurrences),
  },
];

/** Label for an empty findings table. "no suspicious findings." is a clean
 * verdict, so it appears only once analysis has produced artifacts to check;
 * otherwise the label says why there is nothing to show. */
function emptyFindingsLabel(project: ProjectSummary | null): string {
  if (project === null) return "no findings; project status unavailable.";

  if (project.artifact_count > 0) {
    return project.status === "analyzing" ? "no suspicious findings yet; analysis still running." : "no suspicious findings.";
  }

  switch (project.status) {
    case "analyzing":
      return "analysis running; no artifacts parsed yet.";
    case "failed":
      return "analysis failed before producing artifacts; nothing was checked.";
    case "completed":
      return "analysis produced no artifacts; nothing was checked.";
    default:
      return "not analyzed yet; run analysis to produce artifacts and findings.";
  }
}

const findingId = (row: ForensicsFinding): string => row.fingerprint;

export function FindingsTab({ projectId, project }: TabProps & { project: ProjectSummary | null }): JSX.Element {
  const q = useForensicsQuery(projectId, ["findings"], `/forensics/projects/${projectId}/findings`, (raw) => parseRows(raw, parseFinding));
  const diskImagesQ = useDiskImages(projectId, project !== null && project.project_kind !== RAW_DIRECTORY_KIND);
  const diskImages = diskImagesQ.data?.items ?? [];
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, findingId, !q.isLoading && !q.isError);
  const [suppressId, setSuppressId] = useState<string | null>(null);
  const suppress = suppressId === null ? null : rows.find((row) => rowRecordId(row, findingId) === suppressId) ?? null;
  const state = queryState(q, emptyFindingsLabel(project), "/findings", rows.length === 0);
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
              selectedId={selectedId}
              onSelect={toggleRow}
              idOf={findingId}
              rowActions={(r) => {
                const filePath = extractablePath(r.path);
                return (
                  <>
                    {filePath !== null ? (
                      <ExtractBtn projectId={projectId} virtualPath={filePath} diskImages={diskImages} />
                    ) : null}
                    <CtlBtn label="suppress" tone="warn" onClick={() => setSuppressId(rowRecordId(r, findingId))} />
                  </>
                );
              }}
            />
          )
        }
        detail={sel}
        detailId={selectedId}
        onClose={close}
        detailRenderer={(row) => {
          const filePath = extractablePath(row.path);
          const exePath = extractablePath(executableSourcePath(row.raw_record));
          return (
            <div className="forensics-detail-body">
              <KV
                entries={[
                  ["fingerprint", row.fingerprint],
                  ["artifact type", row.artifact_type],
                  ["artifact family", row.artifact_family],
                  ["source tool", row.source_tool],
                  [
                    "executable",
                    exePath !== null ? (
                      <span>
                        {exePath} <ExtractBtn projectId={projectId} virtualPath={exePath} diskImages={diskImages} />
                      </span>
                    ) : (
                      row.executable
                    ),
                  ],
                  [
                    "path",
                    filePath !== null ? (
                      <span>
                        {row.path} <ExtractBtn projectId={projectId} virtualPath={filePath} diskImages={diskImages} />
                      </span>
                    ) : (
                      row.path
                    ),
                  ],
                  ["name", row.name],
                  ["user", row.user],
                  ["reasons", row.suspicious_reasons],
                  ["last run", row.last_run],
                  ["run count", row.run_count],
                  ["occurrences", row.occurrences],
                ]}
              />
              <ForensicsFindingTransition row={row} />
              {row.fingerprint ? (
                <FindingWorkflowHistory
                  findingId={row.fingerprint}
                  observedState={row.workflow_state}
                  className="forensics-workflow-panel"
                  headingClassName="forensics-detail-caption"
                />
              ) : null}
              <div>
                <div className={detailCaption}>raw record</div>
                <DictPanel data={row.raw_record} />
              </div>
            </div>
          );
        }}
      />
      {suppress ? <SuppressFindingForm projectId={projectId} row={suppress} onClose={() => setSuppressId(null)} /> : null}
    </>
  );
}
