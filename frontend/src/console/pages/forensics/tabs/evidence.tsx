import type { JSX } from "react";
import { useState } from "react";

import { useMutation } from "@tanstack/react-query";

import {
  RAW_DIRECTORY_KIND,
  fetchRawEvidence,
  parseEvidencePage,
  useDiskImages,
  useForensicsQuery,
} from "../../../../api/forensics";
import type { EvidenceItem, ProjectSummary } from "../../../../api/forensics";
import { apiErrDetail } from "../../../../api/parse";
import { toast } from "../../../toast";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { TextInput } from "../formControls";
import { CtlBtn, DataTable, KV, renderValue } from "../panels";
import type { TableColumn } from "../panels";
import { CopyBtn, ExtractBtn, FilterField, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

const EVIDENCE_COLS: TableColumn<EvidenceItem>[] = [
  { field: "file_path", label: "path" },
  { field: "evidence_type", label: "type", width: 130 },
  { field: "file_hash_sha256", label: "sha256", width: 220 },
  {
    field: "size_bytes",
    label: "size",
    width: 110,
    numeric: true,
    render: (r) => (r.size_bytes == null ? renderValue(null) : humanBytes(r.size_bytes)),
  },
];

/** Rows per request; the list route caps page_size at 500. */
const PAGE_SIZE = 100;

/** Save one raw_directory evidence file or directory (zipped by the analyzer). */
function FetchRawBtn({ projectId, evidence }: { projectId: string; evidence: EvidenceItem }): JSX.Element {
  const m = useMutation({
    mutationFn: () => fetchRawEvidence(projectId, evidence),
    onSuccess: (name) => toast.success(`saved ${name}`),
    onError: (e) => toast.fail("fetch", apiErrDetail(e)),
  });
  return (
    <CtlBtn
      label={m.isPending ? "fetching\u2026" : "fetch"}
      title="save this evidence file or directory"
      onClick={() => m.mutate()}
      disabled={m.isPending}
    />
  );
}

const evidenceId = (row: EvidenceItem): string => row.id;

export function EvidenceTab({ projectId, project }: TabProps & { project: ProjectSummary | null }): JSX.Element {
  const [page, setPage] = useState(1);
  const [path, setPath] = useState("");
  const isRaw = project?.project_kind === RAW_DIRECTORY_KIND;
  const qs = `page=${page}&page_size=${PAGE_SIZE}`;
  const q = useForensicsQuery(projectId, ["evidence", qs], `/forensics/projects/${projectId}/evidence?${qs}`, parseEvidencePage);
  const diskImagesQ = useDiskImages(projectId, project !== null && !isRaw);
  const diskImages = diskImagesQ.data?.items ?? [];
  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? null;
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, evidenceId, !q.isLoading && !q.isError);
  const state = queryState(q, "no evidence files.", "/evidence", rows.length === 0);
  return (
    <TableWithDetail
      title="evidence"
      tag={`page ${page} \u00b7 ${rows.length} rows${total != null ? ` \u00b7 total ${total}` : ""}`}
      right={
        <>
          <CtlBtn
            label={<ChevronLeft aria-hidden="true" />}
            title="prev page"
            ariaLabel="Previous page"
            onClick={() => {
              close();
              setPage((p) => Math.max(1, p - 1));
            }}
            disabled={page === 1}
          />
          <CtlBtn
            label={<ChevronRight aria-hidden="true" />}
            title="next page"
            ariaLabel="Next page"
            onClick={() => {
              close();
              setPage((p) => p + 1);
            }}
            disabled={total != null ? page * PAGE_SIZE >= total : rows.length < PAGE_SIZE}
          />
        </>
      }
      filters={
        !isRaw && diskImages.length > 0 ? (
          <FilterField label="in-image path">
            <TextInput value={path} onChange={setPath} placeholder="C:\Windows\System32\drivers\etc\hosts" />
            <ExtractBtn projectId={projectId} virtualPath={path} diskImages={diskImages} />
          </FilterField>
        ) : null
      }
      table={
        state ?? (
          <DataTable
            rows={rows}
            columns={EVIDENCE_COLS}
            selectedId={selectedId}
            onSelect={toggleRow}
            idOf={evidenceId}
            rowActions={isRaw ? (r) => <FetchRawBtn projectId={projectId} evidence={r} /> : undefined}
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
              ["path", row.file_path],
              ["type", row.evidence_type],
              ["size", row.size_bytes == null ? null : `${humanBytes(row.size_bytes)} (${row.size_bytes} bytes)`],
            ]}
          />
          <section aria-label="Recorded SHA-256">
            <div className={detailCaption}>recorded SHA-256</div>
            {row.file_hash_sha256 ? (
              <div className="forensics-hash-detail">
                <code>{row.file_hash_sha256}</code>
                <CopyBtn value={row.file_hash_sha256} label="Copy SHA-256" />
              </div>
            ) : (
              <span>Not recorded</span>
            )}
          </section>
        </div>
      )}
    />
  );
}
