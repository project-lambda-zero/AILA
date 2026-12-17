import type { JSX } from "react";
import { useState } from "react";

import {
  CARVED_FILE_TYPE,
  CARVED_FILE_TYPES_TYPE,
  aggregateCarvedFileTypes,
  carvedFilePath,
  parseArtifactPage,
  useForensicsQuery,
} from "../../../../api/forensics";
import type { Artifact } from "../../../../api/forensics";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Select, TextInput } from "../formControls";
import { CtlBtn, DataTable, DictPanel, KV, renderValue } from "../panels";
import type { TableColumn } from "../panels";
import { DownloadBtn, FilterField, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const ARTIFACT_FAMILIES = [
  "host",
  "user",
  "execution",
  "browser",
  "network",
  "memory",
  "malware",
  "log",
  "filesystem",
  "container",
  "cloud",
  "mobile",
  "firmware",
];

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Project-wide carved file-type histogram from the pcap collector's per-capture
 * summaries. Independent of the table filters; renders nothing until there is
 * at least one summary. */
function CarvedFileTypesStrip({ projectId }: { projectId: string }): JSX.Element | null {
  const q = useForensicsQuery(
    projectId,
    ["artifacts", CARVED_FILE_TYPES_TYPE],
    `/forensics/projects/${projectId}/artifacts?artifact_type=${CARVED_FILE_TYPES_TYPE}&page=1&page_size=250`,
    parseArtifactPage,
  );
  if (!q.data) return null;
  const { items, total } = q.data;
  const agg = aggregateCarvedFileTypes(items);
  if (agg.captures === 0) return null;
  const truncated = total != null && total > items.length;
  return (
    <div className="forensics-carved-summary">
      <span className="forensics-detail-caption">carved file types</span>
      {agg.total_carved === 0 ? (
        <span>
          no files carved from {plural(agg.captures, "capture")}
          {truncated ? ` (first ${items.length} captures)` : ""}
        </span>
      ) : (
        <>
          <span>
            {plural(agg.total_carved, "file")} {"\u00b7"} {plural(agg.captures, "capture")}
            {truncated ? ` (first ${items.length} captures)` : ""}
          </span>
          {agg.mimes.map((m) => (
            <Badge key={m.mime_type} variant="secondary" className="font-mono font-normal">
              {m.mime_type} {m.count}
            </Badge>
          ))}
        </>
      )}
    </div>
  );
}

const ARTIFACT_COLS: TableColumn<Artifact>[] = [
  { field: "artifact_family", label: "family", width: 100 },
  { field: "artifact_type", label: "type" },
  { field: "source_tool", label: "tool", width: 140 },
  {
    field: "lead_score",
    label: "score",
    width: 80,
    numeric: true,
    render: (r) => (r.lead_score == null ? renderValue(null) : r.lead_score.toFixed(2)),
  },
  { field: "source_investigation_id", label: "from inv", width: 120 },
];

const artifactId = (row: Artifact): string => row.id;

export function ArtifactsTab({ projectId }: TabProps): JSX.Element {
  const [family, setFamily] = useState<string>("");
  const [type, setType] = useState<string>("");
  const [source, setSource] = useState<string>("");
  const [invId, setInvId] = useState<string>("");
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const qs = new URLSearchParams();
  if (family) qs.set("artifact_family", family);
  if (type) qs.set("artifact_type", type);
  if (source) qs.set("source", source);
  if (invId) qs.set("investigation_id", invId);
  qs.set("page", String(page));
  qs.set("page_size", String(pageSize));
  const q = useForensicsQuery(projectId, ["artifacts", qs.toString()], `/forensics/projects/${projectId}/artifacts?${qs.toString()}`, parseArtifactPage);
  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? null;
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, artifactId, !q.isLoading && !q.isError);
  const state = queryState(q, "no artifacts match.", "/artifacts", rows.length === 0);
  const carvedOnly = type === CARVED_FILE_TYPE;
  return (
    <TableWithDetail
      title="artifacts"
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
            disabled={total != null ? page * pageSize >= total : rows.length < pageSize}
          />
        </>
      }
      filters={
        <>
          <FilterField label="family">
            <Select
              ariaLabel="Artifact family"
              value={family}
              onChange={(v) => {
                close();
                setFamily(v);
                setPage(1);
              }}
              options={[{ value: "", label: "any" }, ...ARTIFACT_FAMILIES.map((f) => ({ value: f, label: f }))]}
            />
          </FilterField>
          <FilterField label="type">
            <TextInput
              value={type}
              onChange={(v) => {
                close();
                setType(v);
                setPage(1);
              }}
              placeholder="e.g. autorun_entry"
            />
          </FilterField>
          <FilterField label="source">
            <Select
              ariaLabel="Artifact source"
              value={source}
              onChange={(v) => {
                close();
                setSource(v);
                setPage(1);
              }}
              options={[
                { value: "", label: "any" },
                { value: "collectors", label: "collectors" },
                { value: "investigations", label: "investigations" },
              ]}
            />
          </FilterField>
          <FilterField label="investigation id">
            <TextInput
              value={invId}
              onChange={(v) => {
                close();
                setInvId(v);
                setPage(1);
              }}
              placeholder="any investigation"
            />
          </FilterField>
          <CtlBtn
            label={carvedOnly ? "all types" : "carved files"}
            title="pcap files carved by Zeek; each row downloads the extracted bytes"
            tone={carvedOnly ? "muted" : "accent"}
            onClick={() => {
              close();
              setType(carvedOnly ? "" : CARVED_FILE_TYPE);
              setPage(1);
            }}
          />
        </>
      }
      table={
        <>
          <CarvedFileTypesStrip projectId={projectId} />
          {state ?? (
            <DataTable
              rows={rows}
              columns={ARTIFACT_COLS}
              selectedId={selectedId}
              onSelect={toggleRow}
              idOf={artifactId}
              rowActions={(r) =>
                r.carved ? (
                  <DownloadBtn path={carvedFilePath(projectId, r.carved.sha256)} filename={r.carved.filename} label="download" />
                ) : null
              }
            />
          )}
        </>
      }
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV
            entries={[
              ["id", row.id],
              ["family", row.artifact_family],
              ["type", row.artifact_type],
              ["tool", row.source_tool],
              ["lead score", row.lead_score],
              ["evidence id", row.source_evidence_id],
              ["from investigation", row.source_investigation_id],
            ]}
          />
          {row.carved ? (
            <div className="forensics-carved-file">
              <span className="forensics-carved-file-name">{row.carved.filename}</span>
              <span className="forensics-panel-spacer" />
              <DownloadBtn path={carvedFilePath(projectId, row.carved.sha256)} filename={row.carved.filename} label="download carved file" tone="accent" />
            </div>
          ) : null}
          <div className="forensics-detail-section">
            <div className={detailCaption}>data</div>
            <DictPanel data={row.data} initialOpen />
          </div>
        </div>
      )}
    />
  );
}
