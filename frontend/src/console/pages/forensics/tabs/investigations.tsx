import type { JSX } from "react";
import { useState } from "react";

import { parseInvestigationSummary, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { InvestigationSummary } from "../../../../api/forensics";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { StatusBadge } from "../../badges";
import { InvestigateForm } from "../forms";
import { CtlBtn, DataTable, H } from "../panels";
import type { TableColumn } from "../panels";
import { queryState } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<InvestigationSummary>[] = [
  { field: "question", label: "Question" },
  { field: "status", label: "Status", width: 130, render: (r) => <StatusBadge value={r.status} /> },
  {
    field: "attempts_used",
    label: "Attempts",
    width: 90,
    numeric: true,
    render: (r) => `${r.attempts_used}${r.max_attempts != null ? "/" + r.max_attempts : ""}`,
  },
  { field: "confidence", label: "Confidence", width: 110 },
  { field: "final_answer", label: "Final answer" },
  {
    field: "needs_reap",
    label: "Reap",
    width: 70,
    render: (r) =>
      r.needs_reap ? (
        <span style={css(`color:${H.warn};font-size:var(--text-body,0.875rem);font-weight:600;`)}>Needs reap</span>
      ) : (
        "None"
      ),
  },
];

export function InvestigationsTab({ projectId, onOpenInvestigation }: TabProps): JSX.Element {
  const q = useForensicsQuery(
    projectId,
    ["investigations"],
    `/forensics/projects/${projectId}/investigations`,
    (raw) => parseRows(raw, parseInvestigationSummary),
    6000,
  );
  const rows = q.data ?? [];
  const [openForm, setOpenForm] = useState(false);
  const state = queryState(q, "no investigations yet.", "/investigations", rows.length === 0);
  return (
    <>
      <Panel
        title="Investigations"
        eyebrow={`${rows.length}`}
        actions={<CtlBtn label="Ask a question" tone="accent" onClick={() => setOpenForm(true)} />}
        className="forensics-panel"
      >
        {state ?? (
          <DataTable rows={rows} columns={COLS} onSelect={(r) => onOpenInvestigation(r.id)} caption="Forensics investigations" empty="No investigations yet" />
        )}
      </Panel>
      {openForm ? (
        <InvestigateForm projectId={projectId} onClose={() => setOpenForm(false)} onCreated={onOpenInvestigation} />
      ) : null}
    </>
  );
}
