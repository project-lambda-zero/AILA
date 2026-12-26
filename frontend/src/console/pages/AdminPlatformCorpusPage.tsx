/**
 * AdminPlatformCorpusPage -- bespoke platform corpus screen (req 45).
 *
 * The corpus is the platform's export of investigation trajectories into SFT
 * and DPO jsonl bundles used for calibration and fine-tune datasets. Each
 * export walks every configured module's outcome table and writes
 * `manifest.json` + `sft.jsonl` + `dpo.jsonl` into the corpus output directory.
 *
 * This page renders every field `GET /platform/eval/corpus/stats` already ships
 * (the cheap manifest projection -- the jsonl bodies are never re-opened here)
 * and drives `POST /platform/eval/corpus/export` from an in-page build wizard
 * that polls the returned task to a terminal state and refreshes the stats.
 *
 * Corpus export is god-tier only (backend `_require_admin`): a team-scoped admin
 * gets a 403, surfaced verbatim rather than pretending the trigger worked.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CSSProperties, JSX } from "react";
import { useEffect, useMemo, useState } from "react";

import { ApiError, apiFetch, apiFetchEnvelope } from "../../api/client";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { MODULES } from "../nav";
import { Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";

/* ------------------------------- types ----------------------------------- */

interface CorpusStats {
  has_corpus: boolean;
  corpus_dir: string;
  sft_path: string | null;
  dpo_path: string | null;
  manifest_path: string | null;
  generated_at: string | null;
  sft_count: number;
  dpo_count: number;
  investigations: number;
  module_breakdown: Record<string, number>;
  modules: string[];
  min_turns: number;
  max_field_chars: number;
  skipped_short_branches: number;
  skipped_unparseable_decisions: number;
  detail: string | null;
}

interface CorpusExportResponse {
  task_id: string;
  status: string;
  modules: string[] | null;
  lookback_days: number | null;
}

interface TaskStatusView {
  status: string;
  error: string | null;
}

// The four terminal TaskRecord states (mirrors TaskResponse.status literals).
const TERMINAL: Record<string, true> = { done: true, failed: true, cancelled: true, dead_letter: true };
const POLL_INTERVAL_MS = 2000;

/* ------------------------------- styles ---------------------------------- */

const scroll: CSSProperties = css("flex:1;min-height:0;overflow:auto;");
const body: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-4);min-width:0;",
);
const prose: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);color:var(--text-muted);max-width:var(--content-measure);",
);
const cardGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
  gap: "var(--space-3)",
  minWidth: 0,
};
const card: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-1);padding:var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-card);min-width:0;",
);
const cardLabel: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-muted);",
);
const bigNumber: CSSProperties = css(
  "font-family:var(--font-display);font-size:30px;line-height:1.1;color:var(--text-primary);font-variant-numeric:tabular-nums;",
);
const caption: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);",
);
const formStack: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-3);min-width:0;");
const kvGrid: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-2);margin:0;min-width:0;");
const kvRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
  gap: "var(--space-2) var(--space-4)",
  minWidth: 0,
};
const kvLabel: CSSProperties = css("font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-muted);");
const kvVal: CSSProperties = css(
  "margin:0;color:var(--text-primary);font-family:var(--font-mono);font-size:var(--text-body);line-height:var(--line-height-body);overflow-wrap:anywhere;font-variant-numeric:tabular-nums;min-width:0;",
);
const tableWrap: CSSProperties = css(
  "border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-sunk);overflow:auto;width:100%;max-width:100%;",
);
const tableEl: CSSProperties = css("width:100%;border-collapse:collapse;font-family:var(--font-sans);font-size:var(--text-body);");
const tableCaption: CSSProperties = css(
  "caption-side:top;text-align:left;padding:var(--space-2) var(--space-3);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-primary);background:var(--surface-chrome);",
);
const thStyle: CSSProperties = css(
  "text-align:left;padding:var(--space-2) var(--space-3);background:var(--surface-chrome);border-bottom:1px solid var(--border-soft);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-muted);",
);
const tdStyle: CSSProperties = css(
  "padding:var(--space-2) var(--space-3);border-bottom:1px solid var(--border-faint);color:var(--text-primary);vertical-align:top;overflow-wrap:anywhere;",
);
const tdNum: CSSProperties = css(
  "padding:var(--space-2) var(--space-3);border-bottom:1px solid var(--border-faint);color:var(--text-primary);text-align:right;font-variant-numeric:tabular-nums;",
);
const chipRow: CSSProperties = css("display:flex;flex-wrap:wrap;gap:var(--space-2);min-width:0;");
const chip: CSSProperties = css(
  "display:inline-block;padding:var(--space-1) var(--space-2);border:1px solid var(--border-soft);border-radius:var(--radius-sm);font-family:var(--font-mono);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-primary);background:var(--surface-sunk);overflow-wrap:anywhere;",
);
const chipBtn: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-primary);background:transparent;cursor:pointer;",
);
const chipBtnOn: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--accent);border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-on-accent);background:var(--accent);cursor:pointer;",
);
const textInput: CSSProperties = css(
  "padding:var(--space-2) var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);min-height:var(--control-h);min-width:0;width:100%;",
);
const btnPrimary: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-4);border:1px solid var(--accent);border-radius:var(--radius-sm);background:var(--accent);color:var(--text-on-accent);font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);cursor:pointer;",
);
const btnGhost: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:transparent;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);cursor:pointer;",
);
const detailNote: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-muted);overflow-wrap:anywhere;",
);
const errorNote: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--status-signal);white-space:pre-wrap;overflow-wrap:anywhere;",
);
const runningNote: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-primary);",
);
const stepLabel: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-primary);",
);
const rowBetween: CSSProperties = css(
  "display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--space-3);min-width:0;",
);
const rowGap: CSSProperties = css("display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap;min-width:0;");
const fieldGroup: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-1);min-width:0;width:100%;");
const footerLine: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);border-top:1px solid var(--border-faint);padding-top:var(--space-3);overflow-wrap:anywhere;",
);
const statusMeta: CSSProperties = css(
  "display:inline-flex;align-items:center;padding:0 var(--space-3);font-size:var(--text-meta);color:var(--text-muted);",
);

/* ------------------------------ helpers ---------------------------------- */

function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

function fmtInt(n: number): string {
  return Number.isFinite(n) ? Math.trunc(n).toLocaleString() : "\u2014";
}

/* ---------------------------- sub-renderers ------------------------------ */

function CorpusMetadata({ stats }: { stats: CorpusStats }): JSX.Element {
  // Null paths are absent until an export runs; omit them rather than implying
  // that a file exists.
  const rows: { label: string; value: string }[] = [
    { label: "Corpus directory", value: stats.corpus_dir },
  ];
  if (stats.sft_path) rows.push({ label: "SFT path", value: stats.sft_path });
  if (stats.dpo_path) rows.push({ label: "DPO path", value: stats.dpo_path });
  if (stats.manifest_path) rows.push({ label: "Manifest path", value: stats.manifest_path });
  if (stats.generated_at) {
    const date = new Date(stats.generated_at);
    rows.push({
      label: "Generated at",
      value: Number.isNaN(date.getTime()) ? stats.generated_at : date.toLocaleString(),
    });
  }
  rows.push(
    { label: "Minimum turns", value: fmtInt(stats.min_turns) },
    { label: "Maximum field characters", value: fmtInt(stats.max_field_chars) },
    { label: "Skipped short branches", value: fmtInt(stats.skipped_short_branches) },
    { label: "Skipped unparseable decisions", value: fmtInt(stats.skipped_unparseable_decisions) },
  );
  return (
    <Panel title="Manifest metadata">
      <div style={formStack}>
        <dl style={kvGrid}>
          {rows.map((row) => (
            <div key={row.label} style={kvRow}>
              <dt style={kvLabel}>{row.label}</dt>
              <dd style={kvVal}>{row.value}</dd>
            </div>
          ))}
        </dl>
        {stats.modules.length > 0 ? (
          <div style={formStack}>
            <h3 style={stepLabel}>Modules in the last export</h3>
            <div style={chipRow}>
              {stats.modules.map((moduleId) => (
                <code key={moduleId} style={chip}>{moduleId}</code>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

function ModuleBreakdown({ breakdown }: { breakdown: Record<string, number> }): JSX.Element {
  const rows = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  return (
    <Panel title="Module breakdown">
      <QueryState
        empty={rows.length === 0}
        emptyTitle="No module rows"
        emptyText="The latest manifest contains no per-module rows."
      >
        <div style={tableWrap} role="region" aria-label="Module breakdown table" tabIndex={0}>
          <table style={tableEl}>
            <caption style={tableCaption}>Rows in the latest export</caption>
            <thead>
              <tr>
                <th scope="col" style={thStyle}>Module</th>
                <th scope="col" aria-sort="descending" style={{ ...thStyle, textAlign: "right" }}>Rows</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([moduleId, count]) => (
                <tr key={moduleId}>
                  <th scope="row" style={{ ...tdStyle, textAlign: "left" }}>{moduleId}</th>
                  <td style={tdNum}>{fmtInt(count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
    </Panel>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function AdminPlatformCorpusPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["admin", "platform-corpus"],
    queryFn: () => apiFetch<CorpusStats>("/platform/eval/corpus/stats"),
    retry: false,
    staleTime: 30_000,
  });

  const [wizardOpen, setWizardOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [customModule, setCustomModule] = useState("");
  const [fullHistory, setFullHistory] = useState(true);
  const [lookbackDays, setLookbackDays] = useState(30);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Candidate module ids: the SPA's registered modules (the honest "known" set
  // since GET /admin/modules does not exist) plus whatever the last export
  // recorded plus anything the operator typed in.
  const candidateModules = useMemo(() => {
    const set = new Set<string>(MODULES.map((m) => m.id));
    (q.data?.modules ?? []).forEach((m) => set.add(m));
    selectedModules.forEach((m) => set.add(m));
    return [...set].sort();
  }, [q.data?.modules, selectedModules]);

  const closeWizard = (): void => {
    setWizardOpen(false);
    setStep(0);
    setTaskId(null);
    setSubmitError(null);
  };

  const addCustomModule = (): void => {
    const v = customModule.trim();
    if (!v) return;
    setSelectedModules((prev) => (prev.includes(v) ? prev : [...prev, v]));
    setCustomModule("");
  };

  const lookbackValid = fullHistory || (Number.isInteger(lookbackDays) && lookbackDays >= 1 && lookbackDays <= 3650);

  // POST /export only enqueues; the returned task_id is then polled via a
  // react-query interval until the task reaches a terminal state.
  const exportMut = useMutation({
    mutationFn: () => {
      const requestBody = {
        modules: selectedModules.length ? selectedModules : null,
        lookback_days: fullHistory ? null : lookbackDays,
      };
      return apiFetch<CorpusExportResponse>("/platform/eval/corpus/export", {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
    },
    onMutate: () => setSubmitError(null),
    onSuccess: (resp) => setTaskId(resp.task_id),
    onError: (err) => setSubmitError(apiErrMessage(err)),
  });

  const taskQ = useQuery({
    queryKey: ["task", taskId],
    queryFn: () => apiFetchEnvelope<TaskStatusView>(`/tasks/${taskId ?? ""}`),
    enabled: taskId !== null,
    // The task row can lag the enqueue by a beat; tolerate a few 404s.
    retry: (count, err) => err instanceof ApiError && err.status === 404 && count < 5,
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s && TERMINAL[s] ? false : POLL_INTERVAL_MS;
    },
  });

  useEffect(() => {
    const task = taskQ.data;
    if (taskId === null || !task || !TERMINAL[task.status]) return;
    if (task.status === "done") {
      void qc.invalidateQueries({ queryKey: ["admin", "platform-corpus"] });
      setWizardOpen(false);
      setStep(0);
      setTaskId(null);
    } else {
      setSubmitError(`export ${task.status}${task.error ? ` \u2014 ${task.error}` : ""}`);
      setTaskId(null);
    }
  }, [taskQ.data, taskId, qc]);

  const running = exportMut.isPending || taskId !== null;
  const pollStatus = exportMut.isPending ? "queued" : (taskQ.data?.status ?? null);

  const statusStrip = (
    <>
      <span style={{ ...statusMeta, background: "var(--status-ok)", color: "var(--text-on-accent)" }}>
        Admin · platform
      </span>
      <span style={statusMeta}>GET /platform/eval/corpus/stats</span>
      <span style={{ flex: 1 }} />
    </>
  );

  const wizard = wizardOpen ? (
    <Panel
      title="Build corpus"
      eyebrow={`Step ${step + 1} of 3`}
      status={running ? `Task ${pollStatus ?? "queued"}` : undefined}
    >
      <div style={formStack}>
        {step === 0 ? (
          <section style={formStack} aria-labelledby="corpus-modules-heading">
            <h3 id="corpus-modules-heading" style={stepLabel}>Modules</h3>
            <p style={detailNote}>
              Select modules to export, or leave all unselected to use the configured platform.corpus_modules default.
            </p>
            <div style={chipRow} role="group" aria-label="Modules to export">
              {candidateModules.map((moduleId) => {
                const on = selectedModules.includes(moduleId);
                return (
                  <button
                    key={moduleId}
                    className="ui-button"
                    type="button"
                    style={on ? chipBtnOn : chipBtn}
                    aria-pressed={on}
                    onClick={() =>
                      setSelectedModules((prev) => (prev.includes(moduleId) ? prev.filter((x) => x !== moduleId) : [...prev, moduleId]))
                    }
                  >
                    {moduleId}
                  </button>
                );
              })}
            </div>
            <div style={fieldGroup}>
              <label htmlFor="corpus-custom-module" style={stepLabel}>Custom module ID</label>
              <div style={rowGap}>
                <input
                  id="corpus-custom-module"
                  style={{ ...textInput, flex: "1 1 16rem" }}
                  placeholder="Module ID"
                  value={customModule}
                  onChange={(e) => setCustomModule(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCustomModule();
                    }
                  }}
                />
                <button className="ui-button" type="button" style={btnGhost} onClick={addCustomModule} disabled={!customModule.trim()}>
                  Add module
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {step === 1 ? (
          <section style={formStack} aria-labelledby="corpus-lookback-heading">
            <h3 id="corpus-lookback-heading" style={stepLabel}>Lookback window</h3>
            <label style={{ ...rowGap, minHeight: "var(--control-h)", color: "var(--text-primary)", fontSize: "var(--text-body)" }}>
              <input
                type="checkbox"
                checked={fullHistory}
                onChange={(e) => setFullHistory(e.target.checked)}
                style={{ width: 20, height: 20, accentColor: "var(--accent)" }}
              />
              Export full history from every outcome table
            </label>
            {!fullHistory ? (
              <div style={fieldGroup}>
                <label htmlFor="corpus-lookback-days" style={stepLabel}>Days back from now</label>
                <input
                  id="corpus-lookback-days"
                  style={{ ...textInput, maxWidth: "12rem" }}
                  type="number"
                  min={1}
                  max={3650}
                  value={Number.isFinite(lookbackDays) ? String(lookbackDays) : ""}
                  aria-invalid={!lookbackValid}
                  aria-describedby={`corpus-lookback-help${!lookbackValid ? " corpus-lookback-error" : ""}`}
                  onChange={(e) => setLookbackDays(e.target.value === "" ? Number.NaN : Number(e.target.value))}
                />
                <p id="corpus-lookback-help" style={detailNote}>Enter a whole number from 1 to 3650 days.</p>
              </div>
            ) : null}
            {!lookbackValid ? (
              <p id="corpus-lookback-error" role="alert" style={errorNote}>
                Lookback window must be a whole number between 1 and 3650 days.
              </p>
            ) : null}
          </section>
        ) : null}

        {step === 2 ? (
          <section style={formStack} aria-labelledby="corpus-review-heading">
            <h3 id="corpus-review-heading" style={stepLabel}>Review export</h3>
            <dl style={kvGrid}>
              <div style={kvRow}>
                <dt style={kvLabel}>Modules</dt>
                <dd style={kvVal}>
                  {selectedModules.length ? selectedModules.join(", ") : "Configured default (platform.corpus_modules)"}
                </dd>
              </div>
              <div style={kvRow}>
                <dt style={kvLabel}>Lookback</dt>
                <dd style={kvVal}>
                  {fullHistory ? "Full history" : `${lookbackDays} day${lookbackDays === 1 ? "" : "s"}`}
                </dd>
              </div>
            </dl>
            {running ? <p role="status" style={runningNote}>Export task {pollStatus ?? "queued"}…</p> : null}
            {submitError ? <p role="alert" style={errorNote}>{submitError}</p> : null}
          </section>
        ) : null}

        <div style={rowBetween}>
          <button className="ui-button" type="button" style={btnGhost} onClick={closeWizard} disabled={running}>
            Cancel
          </button>
          <div style={rowGap}>
            <button className="ui-button" type="button" style={btnGhost} onClick={() => setStep((s) => s - 1)} disabled={step === 0 || running}>
              Back
            </button>
            {step < 2 ? (
              <button
                className="ui-button"
                type="button"
                style={btnPrimary}
                onClick={() => setStep((s) => s + 1)}
                disabled={step === 1 && !lookbackValid}
              >
                Next
              </button>
            ) : (
              <button
                className="ui-button"
                type="button"
                style={btnPrimary}
                onClick={() => exportMut.mutate()}
                disabled={running || !lookbackValid}
              >
                {running ? "Building\u2026" : "Build corpus"}
              </button>
            )}
          </div>
        </div>
      </div>
    </Panel>
  ) : null;

  const stats = q.data;

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <main style={scroll}>
        <div style={body}>
          <Panel
            title="Platform corpus"
            eyebrow="Admin · evaluation"
            actions={(
              <div style={rowGap}>
                <button
                  className="ui-button"
                  type="button"
                  onClick={() => setWizardOpen(true)}
                  disabled={wizardOpen}
                  style={btnPrimary}
                >
                  Build corpus
                </button>
                <button className="ui-button" type="button" onClick={() => void q.refetch()} disabled={q.isFetching} style={btnGhost}>
                  {q.isFetching ? "Refreshing\u2026" : "Refresh"}
                </button>
              </div>
            )}
          >
            <p style={prose}>
              Export investigation trajectories into SFT and DPO bundles, then inspect the latest manifest and
              per-module row counts.
            </p>
          </Panel>

          <QueryState
            loading={q.isLoading && q.data === undefined}
            error={q.isError ? q.error : null}
            empty={!stats}
            emptyTitle="No corpus statistics"
            emptyText="The corpus statistics endpoint returned no data. Retry the request."
            onRetry={() => void q.refetch()}
          >
            {stats ? (
              <>
                {wizard}

                {stats.has_corpus ? (
                  <>
                    <Panel title="Corpus summary" status={`${fmtInt(stats.investigations)} investigations`}>
                      <div style={cardGrid}>
                        <article style={card}>
                          <span style={cardLabel}>SFT rows</span>
                          <span style={bigNumber}>{fmtInt(stats.sft_count)}</span>
                          <span style={caption}>Supervised fine-tuning examples</span>
                        </article>
                        <article style={card}>
                          <span style={cardLabel}>DPO rows</span>
                          <span style={bigNumber}>{fmtInt(stats.dpo_count)}</span>
                          <span style={caption}>Preference-pair examples</span>
                        </article>
                        <article style={card}>
                          <span style={cardLabel}>Investigations</span>
                          <span style={bigNumber}>{fmtInt(stats.investigations)}</span>
                          <span style={caption}>Trajectories exported</span>
                        </article>
                      </div>
                    </Panel>
                    <ModuleBreakdown breakdown={stats.module_breakdown} />
                    <CorpusMetadata stats={stats} />
                  </>
                ) : (
                  <Panel title="Corpus export" status="Not built">
                    <div style={formStack}>
                      <QueryState
                        empty
                        emptyTitle="No corpus yet"
                        emptyText={stats.detail ?? "Build a corpus from investigation trajectories to populate this page."}
                      />
                      <dl style={kvGrid}>
                        <div style={kvRow}>
                          <dt style={kvLabel}>Corpus directory</dt>
                          <dd style={kvVal}>{stats.corpus_dir}</dd>
                        </div>
                      </dl>
                      <div>
                        <button className="ui-button" type="button" style={btnPrimary} onClick={() => setWizardOpen(true)} disabled={wizardOpen}>
                          Build corpus
                        </button>
                      </div>
                    </div>
                  </Panel>
                )}

                <footer style={footerLine}>
                  Corpus output: {stats.corpus_dir} · Export is restricted to platform administrators.
                </footer>
              </>
            ) : null}
          </QueryState>
        </div>
      </main>
    </ConsoleWindow>
  );
}
