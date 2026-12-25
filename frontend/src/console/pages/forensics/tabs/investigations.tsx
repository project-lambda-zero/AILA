import type { JSX } from "react";
import { useState } from "react";

import { parseInvestigationSummary, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { InvestigationSummary } from "../../../../api/forensics";
import { Plus } from "lucide-react";
import { InvestigateForm } from "../forms";
import { CtlBtn, DataTable, Panel, StatusBadge } from "../panels";
import type { TableColumn } from "../panels";
import { queryState } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<InvestigationSummary>[] = [
  { field: "question", label: "question" },
  { field: "status", label: "status", width: 130, render: (r) => <StatusBadge value={r.status} /> },
  {
    field: "attempts_used",
    label: "attempts",
    width: 90,
    numeric: true,
    render: (r) => `${r.attempts_used}${r.max_attempts != null ? "/" + r.max_attempts : ""}`,
  },
  { field: "confidence", label: "confidence", width: 110 },
  { field: "final_answer", label: "final answer" },
  {
    field: "needs_reap",
    label: "recovery",
    width: 130,
    render: (r) =>
      r.needs_reap ? (
        <StatusBadge value="recovery needed" tone="warn" />
      ) : (
        "not needed"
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
        title="investigations"
        tag={`${rows.length}`}
        right={<CtlBtn label={<><Plus aria-hidden="true" />ask a question</>} ariaLabel="+ ask a question" tone="accent" onClick={() => setOpenForm(true)} />}
      >
        {state ?? (
          <DataTable rows={rows} columns={COLS} idOf={(row) => row.id} onSelect={(r) => onOpenInvestigation(r.id)} empty="no investigations yet." />
        )}
      </Panel>
      {openForm ? (
        <InvestigateForm projectId={projectId} onClose={() => setOpenForm(false)} onCreated={onOpenInvestigation} />
      ) : null}
    </>
  );
}
