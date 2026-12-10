import type { JSX } from "react";

import {
  parseArtifactPage,
  parseInvestigationSummary,
  parseLead,
  parseRows,
  useForensicsQuery,
} from "../../../../api/forensics";
import type { Artifact, InvestigationSummary, Lead, ProjectSummary } from "../../../../api/forensics";
import { CtlBtn, DataTable, KV, Panel, StatusBadge, renderValue } from "../panels";
import type { TableColumn } from "../panels";
import { queryState } from "./shared";

const LEAD_COLS: TableColumn<Lead>[] = [
  { field: "score", label: "score", width: 64, numeric: true, render: (r) => r.score.toFixed(1) },
  { field: "artifact_family", label: "family", width: 90 },
  { field: "artifact_type", label: "type", width: 130 },
  { field: "reason", label: "reason" },
];

const INV_COLS: TableColumn<InvestigationSummary>[] = [
  { field: "question", label: "question" },
  { field: "status", label: "status", width: 120, render: (r) => <StatusBadge value={r.status} /> },
  { field: "attempts_used", label: "turns", width: 70, numeric: true, render: (r) => `${r.attempts_used}${r.max_attempts != null ? "/" + r.max_attempts : ""}` },
  { field: "confidence", label: "confidence", width: 100 },
];

const ART_COLS: TableColumn<Artifact>[] = [
  { field: "artifact_family", label: "family", width: 90 },
  { field: "artifact_type", label: "type" },
  { field: "source_tool", label: "tool", width: 130 },
  { field: "lead_score", label: "score", width: 70, numeric: true, render: (r) => (r.lead_score == null ? renderValue(null) : r.lead_score.toFixed(2)) },
];

export function OverviewTab({
  projectId,
  project,
  projectError,
  projectLoading,
  onRetryProject,
  onOpenInvestigation,
}: {
  projectId: string;
  project: ProjectSummary | null;
  projectError?: unknown;
  projectLoading?: boolean;
  onRetryProject?: () => void;
  onOpenInvestigation: (id: string) => void;
}): JSX.Element {
  const leadsQ = useForensicsQuery(projectId, ["leads-overview"], `/forensics/projects/${projectId}/leads?limit=10`, (raw) => parseRows(raw, parseLead));
  const invQ = useForensicsQuery(
    projectId,
    ["inv-overview"],
    `/forensics/projects/${projectId}/investigations`,
    (raw) => parseRows(raw, parseInvestigationSummary),
    8000,
  );
  const artQ = useForensicsQuery(projectId, ["art-overview"], `/forensics/projects/${projectId}/artifacts?page=1&page_size=10`, parseArtifactPage);

  const leads = leadsQ.data ?? [];
  const invs = invQ.data ?? [];
  const arts = artQ.data?.items ?? [];
  const leadsState = queryState(leadsQ, "no leads yet.", "/leads", leads.length === 0);
  const investigationsState = queryState(invQ, "no investigations yet.", "/investigations", invs.length === 0);
  const artifactsState = queryState(artQ, "no artifacts yet.", "/artifacts", arts.length === 0);
  const failureEntries: [string, unknown][] =
    project?.status === "failed" && project.failure_reason?.trim()
      ? [["failure reason", project.failure_reason]]
      : [];

  return (
    <div className="forensics-overview">
      {/* metadata row */}
      <Panel title="project" tag={project ? `#${projectId.slice(0, 8)}` : ""}>
        {project ? (
          <div className="forensics-overview-metadata">
            <KV
              entries={[
                ["name", project.name],
                ["status", <StatusBadge value={project.status} key="s" />],
                ...failureEntries,
                ["kind", project.project_kind],
                ["analyzer os", project.analyzer_os],
                ["system", project.system_name ?? `#${project.system_id}`],
                ["evidence dir", project.evidence_directory],
              ]}
            />
            <KV
              entries={[
                ["evidence", project.evidence_count],
                ["artifacts", project.artifact_count],
                ["leads", project.lead_count],
                ["investigations", project.investigation_count],
                ["created", project.created_at],
                ["description", project.description],
              ]}
            />
          </div>
        ) : projectError ? (
          <div className="forensics-empty-note forensics-query-error tone-err" role="alert">
            <span className="forensics-query-error-message">
              could not load project: {projectError instanceof Error ? projectError.message : "request failed"}
            </span>
            {onRetryProject ? <CtlBtn label="Retry" ariaLabel="Retry project" tone="accent" onClick={onRetryProject} /> : null}
          </div>
        ) : (
          <div className="forensics-empty-note">{projectLoading ? "loading project\u2026" : "project not loaded."}</div>
        )}
      </Panel>

      {/* leads + investigations row */}
      <div className="forensics-overview-grid">
        <Panel title="top leads" tag={`${leads.length}`}>
          {leadsState ?? <DataTable rows={leads} columns={LEAD_COLS} idOf={(row) => row.id} />}
        </Panel>

        <Panel title="investigations" tag={`${invs.length}`}>
          {investigationsState ?? (
            <DataTable rows={invs} columns={INV_COLS} idOf={(row) => row.id} onSelect={(r) => onOpenInvestigation(r.id)} />
          )}
        </Panel>
      </div>

      {/* artifacts row */}
      <Panel title="recent artifacts" tag={`${arts.length}`} style={{ minHeight: 140 }}>
        {artifactsState ?? <DataTable rows={arts} columns={ART_COLS} idOf={(row) => row.id} />}
      </Panel>
    </div>
  );
}
