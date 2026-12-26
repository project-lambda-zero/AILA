import type { JSX } from "react";

import {
  parseArtifactPage,
  parseInvestigationSummary,
  parseLead,
  parseRows,
  useForensicsQuery,
} from "../../../../api/forensics";
import type { Artifact, InvestigationSummary, Lead, ProjectSummary } from "../../../../api/forensics";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";
import { Panel } from "../../../ui/Panel";
import { StatusBadge } from "../../badges";
import { DataTable, KV } from "../panels";
import type { TableColumn } from "../panels";
import { queryState } from "./shared";

const LEAD_COLS: TableColumn<Lead>[] = [
  { field: "score", label: "Score", width: 64, numeric: true, render: (r) => r.score.toFixed(1) },
  { field: "artifact_family", label: "Family", width: 90 },
  { field: "artifact_type", label: "Type", width: 130 },
  { field: "reason", label: "Reason" },
];

const INV_COLS: TableColumn<InvestigationSummary>[] = [
  { field: "question", label: "Question" },
  { field: "status", label: "Status", width: 120, render: (r) => <StatusBadge value={r.status} /> },
  { field: "attempts_used", label: "Turns", width: 70, numeric: true, render: (r) => `${r.attempts_used}${r.max_attempts != null ? "/" + r.max_attempts : ""}` },
  { field: "confidence", label: "Confidence", width: 100 },
];

const ART_COLS: TableColumn<Artifact>[] = [
  { field: "artifact_family", label: "Family", width: 90 },
  { field: "artifact_type", label: "Type" },
  { field: "source_tool", label: "Tool", width: 130 },
  { field: "lead_score", label: "Score", width: 70, numeric: true, render: (r) => (r.lead_score == null ? "Unavailable" : r.lead_score.toFixed(2)) },
];

export function OverviewTab({
  projectId,
  project,
  onOpenInvestigation,
}: {
  projectId: string;
  project: ProjectSummary | null;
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
  const leadsState = queryState(leadsQ, "No leads yet", "/leads", leads.length === 0);
  const investigationsState = queryState(invQ, "No investigations yet", "/investigations", invs.length === 0);
  const artifactsState = queryState(artQ, "No artifacts yet", "/artifacts", arts.length === 0);

  return (
    <div style={css("display:flex;flex-direction:column;gap:10px;padding:10px;min-height:0;overflow:auto;")}>
      {/* metadata row */}
      <Panel title="project" eyebrow={project ? `#${projectId.slice(0, 8)}` : ""}>
        {project ? (
          <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:12px;min-width:0;")}>
            <KV
              entries={[
                ["name", project.name],
                ["status", <StatusBadge value={project.status} key="s" />],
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
                ["created", project.created_at ?? "Unavailable"],
                ["description", project.description || "Unavailable"],
              ]}
            />
          </div>
        ) : (
          <QueryState empty emptyTitle="Project not loaded" emptyText="Return to the project list and reopen this project." />
        )}
      </Panel>

      {/* leads + investigations row */}
      <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr));gap:12px;min-height:180px;min-width:0;")}>
        <Panel title="top leads" eyebrow={`${leads.length}`}>
          {leadsState ?? <DataTable rows={leads} columns={LEAD_COLS} />}
        </Panel>

        <Panel title="investigations" eyebrow={`${invs.length}`}>
          {investigationsState ?? <DataTable rows={invs} columns={INV_COLS} onSelect={(r) => onOpenInvestigation(r.id)} caption="Project investigations" />}
        </Panel>
      </div>

      {/* artifacts row */}
      <Panel title="recent artifacts" eyebrow={`${arts.length}`}>
        {artifactsState ?? <DataTable rows={arts} columns={ART_COLS} />}
      </Panel>
    </div>
  );
}
