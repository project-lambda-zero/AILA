import type { JSX } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../../../api/client";
import { parseRows, parseSolidEvidence, useForensicsQuery } from "../../../../api/forensics";
import type { SolidEvidence } from "../../../../api/forensics";
import { apiErrDetail } from "../../../../api/parse";
import { toast } from "../../../toast";
import { ConfirmBtn, DataTable, KV, VerdictBadge } from "../panels";
import type { TableColumn } from "../panels";
import { TableWithDetail, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<SolidEvidence>[] = [
  { field: "question", label: "question" },
  { field: "answer", label: "answer" },
  { field: "verdict", label: "verdict", width: 100, render: (r) => <VerdictBadge verdict={r.verdict} /> },
  { field: "confidence", label: "confidence", width: 110 },
  { field: "primary_artifact", label: "artifact" },
  { field: "tagged_by", label: "by", width: 130 },
  { field: "tagged_at", label: "tagged", width: 170 },
];

const solidEvidenceId = (row: SolidEvidence): string => row.id;

export function SolidEvidenceTab({ projectId }: TabProps): JSX.Element {
  const qc = useQueryClient();
  const q = useForensicsQuery(projectId, ["solid-evidence"], `/forensics/projects/${projectId}/solid-evidence`, (raw) => parseRows(raw, parseSolidEvidence));
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, solidEvidenceId, !q.isLoading && !q.isError);
  const state = queryState(q, "no analyst-tagged evidence.", "/solid-evidence", rows.length === 0);
  const del = useMutation({
    mutationFn: async (id: string): Promise<void> => {
      await apiFetch<unknown>(`/forensics/projects/${projectId}/solid-evidence/${id}`, { method: "DELETE" });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "solid-evidence"] });
      close();
    },
    onError: (e) => toast.fail("delete solid evidence", apiErrDetail(e)),
  });
  return (
    <TableWithDetail
      title="solid evidence"
      tag={`${rows.length}`}
      table={
        state ?? (
          <DataTable
            rows={rows}
            columns={COLS}
            selectedId={selectedId}
            onSelect={toggleRow}
            idOf={solidEvidenceId}
            rowActions={(r) => (
              <ConfirmBtn
                label={del.isPending && del.variables === r.id ? "deleting…" : "delete"}
                tone="danger"
                disabled={del.isPending}
                description={`Remove solid evidence "${r.question.trim() || r.id}" (ID ${r.id})? This cannot be undone.`}
                onConfirm={() => del.mutate(r.id)}
              />
            )}
          />
        )
      }
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV
            entries={[
              ["question", row.question],
              ["answer", row.answer],
              ["verdict", <VerdictBadge verdict={row.verdict} key="v" />],
              ["confidence", row.confidence],
              ["primary artifact", row.primary_artifact],
              ["from investigation", row.source_investigation_id],
              ["tagged by", row.tagged_by],
              ["tagged at", row.tagged_at],
              ["notes", row.notes],
              ["corroboration", row.corroboration],
            ]}
          />
        </div>
      )}
    />
  );
}
