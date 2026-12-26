import type { JSX } from "react";
import { useState } from "react";

import { parseLead, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { Lead } from "../../../../api/forensics";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";
import CodeBlock from "../../CodeBlock";
import { Select } from "../formControls";
import { DataTable, KV } from "../panels";
import type { TableColumn } from "../panels";
import { FilterField, TableWithDetail, queryState } from "./shared";
import type { TabProps } from "./shared";

const LEAD_COLS: TableColumn<Lead>[] = [
  {
    field: "score",
    label: "Score",
    width: 70,
    numeric: true,
    render: (r) => r.score.toFixed(1),
  },
  { field: "artifact_family", label: "Family", width: 100 },
  { field: "artifact_type", label: "Type", width: 140 },
  { field: "source_tool", label: "Tool", width: 130 },
  { field: "reason", label: "Reason" },
];

export function LeadsTab({ projectId }: TabProps): JSX.Element {
  const [limit, setLimit] = useState(200);
  const q = useForensicsQuery(projectId, ["leads", String(limit)], `/forensics/projects/${projectId}/leads?limit=${limit}`, (raw) => parseRows(raw, parseLead));
  const rows = q.data ?? [];
  const [sel, setSel] = useState<Lead | null>(null);
  const state = queryState(q, "no leads yet.", "/leads", rows.length === 0);
  return (
    <TableWithDetail
      title="leads"
      tag={`${rows.length} of ${limit}`}
      right={
        <>
          <FilterField label="limit">
            <Select
              value={String(limit)}
              onChange={(v) => setLimit(Number(v))}
              options={[
                { value: "50", label: "50" },
                { value: "200", label: "200" },
                { value: "500", label: "500" },
                { value: "1000", label: "1000" },
              ]}
            />
          </FilterField>
        </>
      }
      table={state ?? <DataTable rows={rows} columns={LEAD_COLS} selected={sel} onSelect={(r) => setSel((c) => (c === r ? null : r))} />}
      detail={sel}
      onClose={() => setSel(null)}
      detailRenderer={(row) => (
        <div style={css("padding:11px 13px;display:flex;flex-direction:column;gap:12px;")}>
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
            <div style={css("font-size:var(--text-meta,0.75rem);font-weight:600;color:var(--text-muted);margin:8px 0 5px;")}>Evidence</div>
            {row.evidence.length === 0 ? (
              <QueryState empty emptyTitle="No supporting excerpts" />
            ) : (
              <div style={css("display:flex;flex-direction:column;gap:6px;")}>
                {row.evidence.map((e, i) => (
                  <div
                    key={i}
                    style={css(
                      "border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);background:var(--surface-sunk);padding:8px;font-size:var(--text-body,0.875rem);line-height:1.4;color:var(--text-primary);min-width:0;",
                    )}
                  >
                    <div style={css("display:flex;flex-wrap:wrap;gap:8px;color:var(--text-muted);margin-bottom:8px;")}>
                      <span style={css("color:var(--accent);font-weight:600;overflow-wrap:anywhere;")}>{e.keyword}</span>
                      <span style={css("font-family:var(--font-mono);overflow-wrap:anywhere;")}>{e.path}</span>
                    </div>
                    <div role="region" aria-label={`Evidence excerpt for ${e.keyword}`} tabIndex={0} style={css("max-width:100%;overflow:auto;")}>
                      <CodeBlock code={e.excerpt} language="plaintext" />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    />
  );
}
