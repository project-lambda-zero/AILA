import type { JSX } from "react";
import { useState } from "react";

import { parseLead, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { Lead } from "../../../../api/forensics";
import { Select } from "../formControls";
import { DataTable, KV } from "../panels";
import type { TableColumn } from "../panels";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Card } from "@/components/ui/card";
import { FilterField, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const LEAD_COLS: TableColumn<Lead>[] = [
  {
    field: "score",
    label: "score",
    width: 70,
    numeric: true,
    render: (r) => r.score.toFixed(1),
  },
  { field: "artifact_family", label: "family", width: 100 },
  { field: "artifact_type", label: "type", width: 140 },
  { field: "source_tool", label: "tool", width: 130 },
  { field: "reason", label: "reason" },
];

// The leads route accepts a limit of 1 to 100; every option stays inside it.
const LIMIT_OPTIONS = ["25", "50", "100"] as const;

const leadId = (row: Lead): string => row.id;

export function LeadsTab({ projectId }: TabProps): JSX.Element {
  const [limit, setLimit] = useState(100);
  const q = useForensicsQuery(projectId, ["leads", String(limit)], `/forensics/projects/${projectId}/leads?limit=${limit}`, (raw) => parseRows(raw, parseLead));
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, leadId, !q.isLoading && !q.isError);
  const state = queryState(q, "no leads yet.", "/leads", rows.length === 0);
  return (
    <TableWithDetail
      title="leads"
      tag={`${rows.length} of ${limit}`}
      right={
        <>
          <FilterField label="limit">
            <Select
              ariaLabel="Lead limit"
              value={String(limit)}
              onChange={(v) => setLimit(Number(v))}
              options={LIMIT_OPTIONS.map((v) => ({ value: v, label: v }))}
            />
          </FilterField>
        </>
      }
      table={state ?? <DataTable rows={rows} columns={LEAD_COLS} selectedId={selectedId} onSelect={toggleRow} idOf={leadId} />}
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV
            entries={[
              ["score", row.score.toFixed(2)],
              ["reason", row.reason],
              ["family", row.artifact_family],
              ["type", row.artifact_type],
              ["tool", row.source_tool],
              ["question families", row.question_families],
              ["related artifact ids", row.related_artifact_ids],
            ]}
          />
          <div>
            <div className={detailCaption}>evidence</div>
            {row.evidence.length === 0 ? (
              <Empty className="forensics-empty-note min-h-16 border-0 p-3">
                <EmptyHeader><EmptyTitle>none.</EmptyTitle></EmptyHeader>
              </Empty>
            ) : (
              <div className="forensics-lead-evidence">
                {row.evidence.map((e, i) => (
                  <Card key={`${e.keyword}:${e.path}:${i}`} size="sm" className="forensics-lead-evidence-card gap-1 py-2">
                    <div className="forensics-lead-evidence-meta">
                      <span className="forensics-lead-keyword">{e.keyword}</span>
                      <span>{e.path}</span>
                    </div>
                    <div className="forensics-lead-excerpt">{e.excerpt}</div>
                  </Card>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    />
  );
}
