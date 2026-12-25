import type { JSX } from "react";
import { useState } from "react";

import { TextMessagePartProvider } from "@assistant-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";

import { apiFetch } from "../../../../api/client";
import { parseRows, parseWriteUp, useForensicsQuery } from "../../../../api/forensics";
import type { WriteUp } from "../../../../api/forensics";
import { apiErrDetail } from "../../../../api/parse";
import { toast } from "../../../toast";
import { ConfirmBtn, CtlBtn, DataTable, KV } from "../panels";
import type { TableColumn } from "../panels";
import { DownloadBtn, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<WriteUp>[] = [
  { field: "title", label: "title" },
  { field: "methodology", label: "methodology" },
  {
    field: "artifacts_referenced",
    label: "artifacts",
    width: 90,
    numeric: true,
    sortValue: (r) => r.artifacts_referenced.length,
    render: (r) => String(r.artifacts_referenced.length),
  },
  { field: "created_at", label: "created", width: 170 },
];

const writeupId = (row: WriteUp): string => row.id;

function WriteupContent({ row }: { row: WriteUp }): JSX.Element {
  const [showRaw, setShowRaw] = useState(false);
  const content = row.content_markdown || "Not recorded";
  return (
    <div>
      <div className="forensics-writeup-heading">
        <div className={detailCaption}>content</div>
        <div className="forensics-detail-actions" role="group" aria-label="Write-up content view">
          <CtlBtn label="Rendered" tone={showRaw ? "muted" : "accent"} onClick={() => setShowRaw(false)} />
          <CtlBtn label="Raw Markdown" tone={showRaw ? "accent" : "muted"} onClick={() => setShowRaw(true)} />
        </div>
      </div>
      {showRaw ? (
        <pre className="forensics-writeup-content">{content}</pre>
      ) : (
        <div className="forensics-writeup-rendered">
          <TextMessagePartProvider text={content}>
            <MarkdownText />
          </TextMessagePartProvider>
        </div>
      )}
    </div>
  );
}

export function WriteupsTab({ projectId }: TabProps): JSX.Element {
  const qc = useQueryClient();
  const q = useForensicsQuery(projectId, ["writeups"], `/forensics/projects/${projectId}/writeups`, (raw) => parseRows(raw, parseWriteUp));
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, writeupId, !q.isLoading && !q.isError);
  const state = queryState(q, "no write-ups yet.", "/writeups", rows.length === 0);
  const del = useMutation({
    mutationFn: async (id: string): Promise<void> => {
      await apiFetch<unknown>(`/forensics/projects/${projectId}/writeups/${id}`, { method: "DELETE" });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "writeups"] });
      close();
    },
    onError: (e) => toast.fail("delete write-up", apiErrDetail(e)),
  });
  return (
    <TableWithDetail
      title="write-ups"
      tag={`${rows.length}`}
      right={
        <DownloadBtn
          path={`/forensics/projects/${projectId}/writeups.md`}
          filename={`writeups-${projectId.slice(0, 8)}.md`}
          label="download all .md"
        />
      }
      table={
        state ?? (
          <DataTable
            rows={rows}
            columns={COLS}
            selectedId={selectedId}
            onSelect={toggleRow}
            idOf={writeupId}
            rowActions={(r) => (
              <div className="forensics-row-actions">
                <DownloadBtn path={`/forensics/projects/${projectId}/writeups/${r.id}.md`} filename={`${r.title || r.id}.md`} label="download" />
                <ConfirmBtn
                  label={del.isPending && del.variables === r.id ? "deleting…" : "delete"}
                  tone="danger"
                  disabled={del.isPending}
                  description={`Delete write-up "${r.title.trim() || r.id}" (ID ${r.id})? This cannot be undone.`}
                  onConfirm={() => del.mutate(r.id)}
                />
              </div>
            )}
          />
        )
      }
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV entries={[["title", row.title], ["methodology", row.methodology], ["investigation", row.investigation_id], ["created", row.created_at], ["artifacts referenced", row.artifacts_referenced]]} />
          <WriteupContent key={row.id} row={row} />
        </div>
      )}
    />
  );
}
