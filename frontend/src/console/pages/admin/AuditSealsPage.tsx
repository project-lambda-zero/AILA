/** Audit seals console over /audit/seals (admin): list the cryptographic
 * seals recorded for one run with their verify state, page through them, and
 * export a since/until window as a JSON download. The export reuses the
 * Bearer-authed fetch stack (apiFetch stamps the token) and materializes the
 * file client-side so the download carries the operator's auth. */
import { useState } from "react";
import type { JSX } from "react";

import { fetchAuditSealExport, useAuditSeals } from "../../../api/admin";
import type { AuditSeal } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { Panel, QueryState } from "../../ui";
import { ActionButton, AdminWindow, FAINT, Field, MONO, SubmitButton, Table, actionRow, controlStyle, fmtTime } from "./kit";

function boolMark(v: boolean | null): JSX.Element {
  if (v == null) return <span style={css(FAINT)}>Unavailable</span>;
  return <span style={css(`color:${v ? "var(--status-ok)" : "var(--status-warn)"};`)}>{v ? "pass" : "fail"}</span>;
}

function downloadJson(filename: string, rows: unknown[]): void {
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function AuditSealsPage(props: ModulePageProps): JSX.Element {
  const [runDraft, setRunDraft] = useState("");
  const [runId, setRunId] = useState("");
  const [includeContent, setIncludeContent] = useState(false);
  const [page, setPage] = useState(1);
  const sealsQ = useAuditSeals(runId, includeContent, page);

  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [exporting, setExporting] = useState(false);

  const sealColumns = [
    { label: "Timestamp", cell: (s: AuditSeal) => fmtTime(s.timestamp), sortValue: (s: AuditSeal) => s.timestamp },
    { label: "Task", cell: (s: AuditSeal) => s.task_type },
    { label: "Model", cell: (s: AuditSeal) => s.model_id },
    { label: "Seal hash", cell: (s: AuditSeal) => <code style={css(MONO + "overflow-wrap:anywhere;")}>{s.seal_hash}</code> },
    { label: "Evidence", cell: (s: AuditSeal) => boolMark(s.evidence_validation_pass) },
    { label: "Content", cell: (s: AuditSeal) => (s.content_stored ? "stored" : "Not stored") },
  ] as const;

  const pages = sealsQ.data?.pages ?? 0;

  const runExport = (): void => {
    setExporting(true);
    fetchAuditSealExport(since, until, includeContent)
      .then((rows) => {
        downloadJson(`audit-seals-${since.slice(0, 10)}-${until.slice(0, 10)}.json`, rows);
        toast.success(`exported ${rows.length} seals`);
      })
      .catch((e: unknown) => toast.fail("seal export", e))
      .finally(() => setExporting(false));
  };

  return (
    <AdminWindow page={props}>
      <Panel title="Seals for run">
        <form
          style={actionRow}
          onSubmit={(e) => {
            e.preventDefault();
            setRunId(runDraft.trim());
            setPage(1);
          }}
        >
          <Field label="Run ID">
            <input value={runDraft} onChange={(e) => setRunDraft(e.target.value)} placeholder="Run identifier" style={{ ...controlStyle, maxWidth: 560 }} />
          </Field>
          <label style={css("display:flex;align-items:center;gap:var(--space-2);min-height:max(var(--space-8),var(--control-h));font-size:0.875rem;color:var(--text-muted);cursor:pointer;")}>
            <input type="checkbox" checked={includeContent} onChange={(e) => setIncludeContent(e.target.checked)} style={css("width:var(--space-6);height:var(--space-6);margin:0;accent-color:var(--accent);")} />
            Include content
          </label>
          <SubmitButton label="List seals" disabled={runDraft.trim() === ""} pending={sealsQ.isFetching} />
        </form>
        {runId === "" ? (
          <div style={css(FAINT + "font-size:0.875rem;")}>Enter a run id to list its seals.</div>
        ) : (
          <>
            <QueryState loading={sealsQ.isLoading} error={sealsQ.error} empty={(sealsQ.data?.items.length ?? 0) === 0} emptyTitle="No seals recorded" emptyText="No seals were recorded for this run." onRetry={() => void sealsQ.refetch()} />
            {(sealsQ.data?.items.length ?? 0) > 0 ? (
              <>
                <Table caption="Audit seals" rows={sealsQ.data?.items ?? []} columns={sealColumns} rowKey={(s) => `${s.id ?? s.seal_hash}`} />
                <div style={actionRow}>
                  <ActionButton label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} />
                  <span style={css(FAINT + MONO + "font-size:0.875rem;")}>
                    Page {page} of {pages}
                  </span>
                  <span style={css(FAINT + MONO + "font-size:0.875rem;")}>
                    {sealsQ.data?.total ?? 0} seals
                  </span>
                  <ActionButton label="Next page" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} />
                </div>
              </>
            ) : null}
          </>
        )}
      </Panel>

      <Panel title="Export by time window">
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:var(--space-2);max-width:560px;")}>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(FAINT + "font-size:0.875rem;")}>Since (ISO datetime)</span>
            <input type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)} style={controlStyle} />
          </label>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(FAINT + "font-size:0.875rem;")}>Until (ISO datetime)</span>
            <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} style={controlStyle} />
          </label>
        </div>
        <div style={actionRow}>
          <span style={css(FAINT + "font-size:0.875rem;")}>Exports every page of GET /audit/seals/export with the session Bearer token and downloads a JSON file.</span>
          <span style={css("flex:1;")} />
          <ActionButton label="Export seals" tone="accent" pending={exporting} disabled={since === "" || until === ""} onClick={runExport} />
        </div>
      </Panel>
    </AdminWindow>
  );
}
