/**
 * Shared scaffolding for the forensics project tabs: tab props, the
 * loading/error/empty state line, the table + detail split layout, filter
 * labels, the timeline confidence options, and the Bearer-authenticated
 * download button.
 */
import type { JSX, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, Download, X } from "lucide-react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";

import { downloadForensicsFile, pathBaseName, retrieveImageFile } from "../../../../api/forensics";
import type { EvidenceItem } from "../../../../api/forensics";
import { ApiError } from "../../../../api/client";
import { apiErrDetail, asRecord } from "../../../../api/parse";
import { toast } from "../../../toast";
import { Field, Select } from "../formControls";
import { CtlBtn, KV, Panel, rowRecordId } from "../panels";

export interface TabProps {
  projectId: string;
  /** Sub-route callback shared with the page-level router (opens the
   *  Investigations drill-down via `section="inv:<id>"`). */
  onOpenInvestigation: (investigationId: string) => void;
}

/** Human-readable API detail without dumping an unparsed JSON error envelope. */
export function forensicsErrorMessage(error: unknown): string {
  const detail = apiErrDetail(error).trim();
  try {
    JSON.parse(detail);
  } catch {
    return detail;
  }
  return error instanceof ApiError ? `Request failed (HTTP ${error.status}).` : "Request failed.";
}

/** Loading / error / empty placeholder for a tab query, or `null` when the
 * table should render. A plain function (not a component) so callers can
 * write `queryState(...) ?? <DataTable ... />`. */
export function queryState(
  q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown },
  emptyLabel: string,
  endpoint: string,
  empty: boolean,
): JSX.Element | null {
  if (q.isLoading) return (
    <div className="forensics-empty-note gap-2" role="status">
      <Spinner aria-hidden="true" />
      <span>{"loading…"}</span>
    </div>
  );
  if (q.isError) {
    const msg = forensicsErrorMessage(q.error);
    return (
      <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
        <AlertDescription className="forensics-query-error-message">could not load {endpoint}: {msg}</AlertDescription>
        <AlertAction className="static">
          <CtlBtn label="Retry" ariaLabel={`Retry ${endpoint}`} tone="accent" onClick={() => void q.refetch()} />
        </AlertAction>
      </Alert>
    );
  }
  if (empty) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader>
        <EmptyTitle>{emptyLabel}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
  return null;
}

export const CONF_OPTIONS = [
  { value: "low", label: "low (any event-time)" },
  { value: "medium", label: "medium (default)" },
  { value: "high", label: "high (confirmed only)" },
];

/** Select by stable record id and always resolve the newest object from the
 * latest rows. Reconciliation runs only after a settled successful load so a
 * transient loading/error state cannot discard the operator's selection. */
export function useStableRowSelection<R extends object>(
  rows: R[],
  idOf: (row: R) => string,
  reconcile: boolean,
): {
  selectedId: string | null;
  selected: R | null;
  toggleRow: (row: R) => void;
  close: () => void;
} {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId === null ? null : rows.find((row) => rowRecordId(row, idOf) === selectedId) ?? null;

  useEffect(() => {
    if (!reconcile || selectedId === null) return;
    if (!rows.some((row) => rowRecordId(row, idOf) === selectedId)) setSelectedId(null);
  }, [idOf, reconcile, rows, selectedId]);

  return {
    selectedId,
    selected,
    toggleRow: (row) => {
      const id = rowRecordId(row, idOf);
      setSelectedId((current) => (current === id ? null : id));
    },
    close: () => setSelectedId(null),
  };
}

/** Uppercase section caption used above detail sub-blocks. */
export const detailCaption = "forensics-detail-caption mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground";

/** Copy a complete analyst-facing value without truncating the visible text. */
export function CopyBtn({ value, label }: { value: string; label: string }): JSX.Element {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  return (
    <CtlBtn
      label={<>{isCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{isCopied ? "copied" : label}</>}
      ariaLabel={isCopied ? `${label} copied` : label}
      title={isCopied ? "Copied to clipboard" : label}
      onClick={() => copyToClipboard(value)}
    />
  );
}

/** Download control: fetches `path` with the Bearer token, shows a pending
 * label while the request runs, and toasts the backend detail on failure. */
export function DownloadBtn({
  path,
  filename,
  label,
  tone = "muted",
  disabled,
  disabledReason,
}: {
  path: string;
  filename: string;
  label: string;
  tone?: "accent" | "muted";
  disabled?: boolean;
  disabledReason?: string;
}): JSX.Element {
  const m = useMutation({
    mutationFn: () => downloadForensicsFile(path, filename),
    onError: (e) => toast.fail("download", apiErrDetail(e)),
  });
  return (
    <CtlBtn
      label={<><Download aria-hidden="true" />{m.isPending ? "downloading…" : label}</>}
      title={disabled && disabledReason ? disabledReason : filename}
      tone={tone}
      onClick={() => m.mutate()}
      disabled={disabled || m.isPending}
    />
  );
}

/** Extract an in-image path from a disk image and save it locally. Success
 * and failure both surface as toasts. */
function useExtractFile(projectId: string) {
  return useMutation({
    mutationFn: ({ virtualPath, evidenceId }: { virtualPath: string; evidenceId: string | null }) =>
      retrieveImageFile(projectId, virtualPath, evidenceId),
    onSuccess: (name) => toast.success(`saved ${name}`),
    onError: (e) => toast.fail("extract", apiErrDetail(e)),
  });
}

/** Extract control for an in-image path. Renders nothing when the project has
 * no disk image. With several images it adds a picker; the chosen image's id
 * is sent as `evidence_id`, otherwise the backend uses the only image. */
export function ExtractBtn({
  projectId,
  virtualPath,
  diskImages,
}: {
  projectId: string;
  virtualPath: string;
  diskImages: EvidenceItem[];
}): JSX.Element | null {
  const [chosen, setChosen] = useState("");
  const m = useExtractFile(projectId);
  const first = diskImages[0];
  if (first === undefined) return null;
  const selected = diskImages.find((i) => i.id === chosen) ?? first;
  const multi = diskImages.length > 1;
  const trimmed = virtualPath.trim();
  return (
    <>
      {multi ? (
        <Select
          ariaLabel="Evidence image for extraction"
          value={selected.id}
          onChange={setChosen}
          options={diskImages.map((i) => ({ value: i.id, label: pathBaseName(i.file_path) ?? i.file_path }))}
        />
      ) : null}
      <CtlBtn
        label={m.isPending ? "extracting\u2026" : "extract"}
        title="save this in-image path to a local file"
        onClick={() => m.mutate({ virtualPath: trimmed, evidenceId: multi ? selected.id : null })}
        disabled={trimmed === "" || m.isPending}
      />
    </>
  );
}

const RECORD_NAME_FIELDS = [
  "display_name",
  "name",
  "title",
  "file_path",
  "question_text",
  "question",
  "description",
  "path",
  "executable",
  "artifact_type",
  "event_type",
  "reason",
] as const;

function existingRecordName(row: unknown): string | null {
  const record = asRecord(row);
  if (!record) return null;
  for (const field of RECORD_NAME_FIELDS) {
    const value = record[field];
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

export function TableWithDetail<R>({
  title,
  tag,
  right,
  filters,
  table,
  detail,
  detailId,
  onClose,
  detailRenderer,
}: {
  title: string;
  tag?: string;
  right?: ReactNode;
  filters?: ReactNode;
  table: ReactNode;
  detail: R | null;
  detailId: string | null;
  onClose: () => void;
  detailRenderer?: (row: R) => ReactNode;
}): JSX.Element {
  const showDetail = detail !== null && detail !== undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const returnFocusId = useRef<string | null>(null);
  useEffect(() => {
    if (showDetail) {
      returnFocusId.current = detailId;
      if (window.matchMedia?.("(max-width: 900px)").matches) backRef.current?.focus({ preventScroll: true });
      return;
    }
    const focusId = returnFocusId.current;
    returnFocusId.current = null;
    if (!focusId) return;
    const row = Array.from(rootRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row-id]") ?? [])
      .find((candidate) => candidate.dataset.rowId === focusId);
    row?.focus({ preventScroll: true });
  }, [detailId, showDetail]);
  const recordName = showDetail ? existingRecordName(detail) : null;
  const identity = (
    <span className="forensics-detail-identity">
      <span className="forensics-detail-name">{recordName ?? "Record details"}</span>
      <span className="forensics-detail-id">ID {detailId?.trim() || "Not recorded"}</span>
    </span>
  );
  return (
    <div className="forensics-table-detail" ref={rootRef}>
      {filters ? <div className="forensics-filters">{filters}</div> : null}
      <div className={`forensics-table-detail-body${showDetail ? " has-detail" : ""}`}>
        <div className="forensics-table-list">
          <Panel title={title} tag={tag} right={right}>
            {table}
          </Panel>
        </div>
        {showDetail ? (
          <div className="forensics-table-detail-pane">
            <Panel
              title={identity}
              right={
                <span className="forensics-detail-actions">
                  <Button
                    ref={backRef}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="forensics-detail-back"
                    onClick={onClose}
                  >
                    <ArrowLeft aria-hidden="true" />
                    Back to list
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="forensics-detail-close"
                    aria-label="Close detail"
                    title="Close detail"
                    onClick={onClose}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </span>
              }
            >
              {detailRenderer ? (
                detailRenderer(detail)
              ) : (
                <KV entries={Object.entries(asRecord(detail) ?? {})} />
              )}
            </Panel>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function FilterField({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="forensics-filter-field">
      <Field label={label}>{children}</Field>
    </div>
  );
}
