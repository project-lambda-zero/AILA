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

import {
  Button,
  InlineLoading,
  InlineNotification,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CSSProperties, JSX } from "react";
import { useEffect, useMemo, useState } from "react";

import { ApiError, apiFetch } from "../../api/client";
import { fetchTaskStatus } from "../../api/tasks";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { MODULES } from "../nav";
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

// The four terminal TaskRecord states (mirrors TaskResponse.status literals).
const TERMINAL: Record<string, true> = { done: true, failed: true, cancelled: true, dead_letter: true };
const POLL_INTERVAL_MS = 2000;

/* ------------------------------- styles ---------------------------------- */

const scroll: CSSProperties = css("flex:1;min-height:0;overflow:auto;");
const body: CSSProperties = css("display:flex;flex-direction:column;gap:16px;padding:var(--space-4);");
const sectionTitle: CSSProperties = css(
  "font-family:var(--font-mono);font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:var(--text-faint);",
);
const prose: CSSProperties = css(
  "font-family:var(--font-sans);font-size:13px;line-height:1.6;color:var(--text-muted);max-width:78ch;",
);
const cardGrid: CSSProperties = css(
  "display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:var(--space-3);",
);
const card: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-1);padding:var(--space-3) var(--space-4);border:1px solid var(--border-soft);border-radius:3px;background:color-mix(in srgb,var(--surface-card) 84%,transparent);min-width:0;",
);
const cardLabel: CSSProperties = css(
  "font-family:var(--font-mono);font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-faint);",
);
const bigNumber: CSSProperties = css(
  "font-family:var(--font-display);font-size:30px;line-height:1;color:var(--text-primary);font-variant-numeric:tabular-nums;",
);
const caption: CSSProperties = css(
  "font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--text-faint);",
);
const panel: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-3);padding:var(--space-3) var(--space-4);border:1px solid var(--border-soft);border-radius:3px;background:color-mix(in srgb,var(--surface-card) 84%,transparent);",
);
const wizardPanel: CSSProperties = css(
  "display:flex;flex-direction:column;gap:12px;padding:var(--space-4);border:1px solid var(--accent);border-radius:3px;background:color-mix(in srgb,var(--surface-card) 92%,transparent);",
);
const kvGrid: CSSProperties = css(
  "display:grid;grid-template-columns:minmax(140px,180px) 1fr;gap:var(--space-1) var(--space-4);font-family:var(--font-mono);font-size:13px;align-content:start;",
);
const kvLabel: CSSProperties = css("color:var(--text-faint);letter-spacing:0.04em;");
const kvVal: CSSProperties = css("color:var(--text-primary);word-break:break-word;font-variant-numeric:tabular-nums;");
const chipRow: CSSProperties = css("display:flex;flex-wrap:wrap;gap:var(--space-2);");
const chip: CSSProperties = css(
  "display:inline-block;padding:var(--space-1) var(--space-2);border:1px solid var(--border-soft);border-radius:2px;font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--text-primary);background:var(--surface-sunk);",
);
const chipBtn: CSSProperties = css(
  "padding:var(--space-1) var(--space-3);border:1px solid var(--border-soft);border-radius:2px;font-family:var(--font-mono);font-size:13px;letter-spacing:0.04em;color:var(--text-muted);background:transparent;cursor:pointer;",
);
const chipBtnOn: CSSProperties = css(
  "padding:var(--space-1) var(--space-3);border:1px solid var(--accent);border-radius:2px;font-family:var(--font-mono);font-size:13px;letter-spacing:0.04em;color:var(--text-on-accent);background:var(--accent);cursor:pointer;",
);
const textInput: CSSProperties = css(
  "padding:var(--space-1) var(--space-2);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-mono);font-size:13px;min-width:180px;",
);
const btnPrimary: CSSProperties = css(
  "padding:var(--space-1) var(--space-4);border:1px solid var(--accent);border-radius:2px;background:var(--accent);color:var(--text-on-accent);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;",
);
const btnGhost: CSSProperties = css(
  "padding:var(--space-1) var(--space-3);border:1px solid var(--border-soft);border-radius:2px;background:transparent;color:var(--text-muted);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;",
);
const refreshBtn: CSSProperties = css(
  "padding:var(--space-1) var(--space-3);border:1px solid var(--border-soft);border-radius:2px;background:transparent;color:var(--text-muted);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;",
);
const detailNote: CSSProperties = css(
  "font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--text-muted);",
);
const errorNote: CSSProperties = css(
  "font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--status-warn);white-space:pre-wrap;word-break:break-word;",
);
const runningNote: CSSProperties = css(
  "font-family:var(--font-mono);font-size:13px;color:var(--text-primary);letter-spacing:0.04em;",
);
const stepLabel: CSSProperties = css(
  "font-family:var(--font-mono);font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:var(--text-faint);",
);
const rowBetween: CSSProperties = css("display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);");
const rowGap: CSSProperties = css("display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap;");
const footerLine: CSSProperties = css(
  "font-family:var(--font-mono);font-size:13px;line-height:1.6;color:var(--text-faint);letter-spacing:0.03em;border-top:1px solid var(--border-faint);padding-top:var(--space-3);",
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
  // manifest_path / sft_path / dpo_path are absent (null) until an export runs;
  // corpus_dir is always resolved. Skip the null rows so nothing renders a lie.
  const rows: { label: string; value: string }[] = [];
  rows.push({ label: "corpus dir", value: stats.corpus_dir });
  if (stats.sft_path) rows.push({ label: "sft path", value: stats.sft_path });
  if (stats.dpo_path) rows.push({ label: "dpo path", value: stats.dpo_path });
  if (stats.manifest_path) rows.push({ label: "manifest path", value: stats.manifest_path });
  if (stats.generated_at) {
    const d = new Date(stats.generated_at);
    rows.push({ label: "generated at", value: Number.isNaN(d.getTime()) ? stats.generated_at : d.toLocaleString() });
  }
  rows.push({ label: "min turns", value: fmtInt(stats.min_turns) });
  rows.push({ label: "max field chars", value: fmtInt(stats.max_field_chars) });
  rows.push({ label: "skipped short branches", value: fmtInt(stats.skipped_short_branches) });
  rows.push({ label: "skipped unparseable", value: fmtInt(stats.skipped_unparseable_decisions) });
  return (
    <div style={panel}>
      <span style={sectionTitle}>manifest metadata</span>
      <div style={kvGrid}>
        {rows.map((r) => (
          <div key={r.label} style={{ display: "contents" }}>
            <span style={kvLabel}>{r.label}</span>
            <span style={kvVal}>{r.value}</span>
          </div>
        ))}
      </div>
      {stats.modules.length > 0 ? (
        <div style={css("display:flex;flex-direction:column;gap:var(--space-2);")}>
          <span style={stepLabel}>modules in last export</span>
          <div style={chipRow}>
            {stats.modules.map((m) => (
              <span key={m} style={chip}>
                {m}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ModuleBreakdown({ breakdown }: { breakdown: Record<string, number> }): JSX.Element {
  const rows = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  return (
    <div style={panel}>
      <span style={sectionTitle}>module breakdown</span>
      {rows.length === 0 ? (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="No per-module rows recorded in this manifest."
        />
      ) : (
        <TableContainer
          title="Corpus module breakdown"
          role="region"
          aria-label="Corpus module breakdown"
          tabIndex={0}
          style={{ maxWidth: 520, minWidth: 0, overflowX: "auto" }}
        >
          <Table size="sm">
            <TableHead>
              <TableRow>
                <TableHeader scope="col">Module</TableHeader>
                <TableHeader scope="col" style={{ textAlign: "right" }}>Rows</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(([mod, count]) => (
                <TableRow key={mod}>
                  <TableCell>{mod}</TableCell>
                  <TableCell style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                    {fmtInt(count)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </div>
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
    queryFn: () => fetchTaskStatus(taskId ?? ""),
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
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 var(--space-3)",
          background: "var(--status-ok)",
          color: "var(--text-on-accent)",
          fontWeight: 700,
          letterSpacing: "0.14em",
        }}
      >
        admin &middot; platform
      </span>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 var(--space-3)",
          textTransform: "none",
          letterSpacing: "0.03em",
          color: "var(--text-muted)",
        }}
      >
        GET /platform/eval/corpus/stats
      </span>
      <span style={{ flex: 1 }} />
    </>
  );

  const wizard = wizardOpen ? (
    <div style={wizardPanel}>
      <div style={rowBetween}>
        <span style={sectionTitle}>build corpus</span>
        <span style={stepLabel}>step {step + 1} / 3</span>
      </div>

      {step === 0 ? (
        <div style={css("display:flex;flex-direction:column;gap:var(--space-3);")}>
          <span style={stepLabel}>modules</span>
          <span style={caption}>
            select modules to export, or leave all off to use the configured platform.corpus_modules default.
          </span>
          <div style={chipRow}>
            {candidateModules.map((m) => {
              const on = selectedModules.includes(m);
              return (
                <button
                  key={m}
                  type="button"
                  style={on ? chipBtnOn : chipBtn}
                  onClick={() =>
                    setSelectedModules((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]))
                  }
                >
                  {m}
                </button>
              );
            })}
          </div>
          <div style={rowGap}>
            <input
              style={textInput}
              placeholder="add module id"
              value={customModule}
              onChange={(e) => setCustomModule(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustomModule();
                }
              }}
            />
            <button type="button" style={btnGhost} onClick={addCustomModule} disabled={!customModule.trim()}>
              add
            </button>
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <div style={css("display:flex;flex-direction:column;gap:var(--space-3);")}>
          <span style={stepLabel}>lookback window</span>
          <label style={rowGap}>
            <input type="checkbox" checked={fullHistory} onChange={(e) => setFullHistory(e.target.checked)} />
            <span style={caption}>full history (scan everything the outcome tables carry)</span>
          </label>
          {!fullHistory ? (
            <div style={rowGap}>
              <input
                style={{ ...textInput, minWidth: 120 }}
                type="number"
                min={1}
                max={3650}
                value={Number.isFinite(lookbackDays) ? String(lookbackDays) : ""}
                onChange={(e) => setLookbackDays(e.target.value === "" ? Number.NaN : Number(e.target.value))}
              />
              <span style={caption}>days back from now (1..3650)</span>
            </div>
          ) : null}
          {!lookbackValid ? (
            <span style={errorNote}>lookback window must be an integer between 1 and 3650 days.</span>
          ) : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div style={css("display:flex;flex-direction:column;gap:var(--space-3);")}>
          <span style={stepLabel}>review</span>
          <div style={kvGrid}>
            <span style={kvLabel}>modules</span>
            <span style={kvVal}>
              {selectedModules.length ? selectedModules.join(", ") : "configured default (platform.corpus_modules)"}
            </span>
            <span style={kvLabel}>lookback</span>
            <span style={kvVal}>
              {fullHistory ? "full history" : `${lookbackDays} day${lookbackDays === 1 ? "" : "s"}`}
            </span>
          </div>
          {running ? (
            <span style={runningNote}>export task {pollStatus ?? "queued"}&#8230;</span>
          ) : null}
          {submitError ? <span style={errorNote}>{submitError}</span> : null}
        </div>
      ) : null}

      <div style={rowBetween}>
        <button type="button" style={btnGhost} onClick={closeWizard} disabled={running}>
          cancel
        </button>
        <div style={rowGap}>
          <button type="button" style={btnGhost} onClick={() => setStep((s) => s - 1)} disabled={step === 0 || running}>
            back
          </button>
          {step < 2 ? (
            <button
              type="button"
              style={btnPrimary}
              onClick={() => setStep((s) => s + 1)}
              disabled={step === 1 && !lookbackValid}
            >
              next
            </button>
          ) : (
            <button
              type="button"
              style={btnPrimary}
              onClick={() => exportMut.mutate()}
              disabled={running || !lookbackValid}
            >
              {running ? "building\u2026" : "build corpus"}
            </button>
          )}
        </div>
      </div>
    </div>
  ) : null;

  let content: JSX.Element;
  if (q.isPending) {
    content = <InlineLoading status="active" description="Loading corpus stats…" />;
  } else if (q.isError) {
    content = (
      <div style={css("display:flex;flex-direction:column;align-items:flex-start;gap:8px;")}>
        <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title="Could not load corpus stats"
          subtitle={apiErrMessage(q.error)}
        />
        <Button kind="ghost" size="sm" onClick={() => void q.refetch()}>Retry</Button>
      </div>
    );
  } else if (!q.data) {
    content = <InlineNotification kind="info" lowContrast hideCloseButton title="No corpus stats returned." />;
  } else {
    const stats = q.data;
    content = (
      <div style={scroll}>
        <div style={body}>
          {wizard}

          {stats.has_corpus ? (
            <>
              <div style={cardGrid}>
                <div style={card}>
                  <span style={cardLabel}>sft rows</span>
                  <span style={bigNumber}>{fmtInt(stats.sft_count)}</span>
                  <span style={caption}>supervised fine-tune examples</span>
                </div>
                <div style={card}>
                  <span style={cardLabel}>dpo rows</span>
                  <span style={bigNumber}>{fmtInt(stats.dpo_count)}</span>
                  <span style={caption}>preference-pair examples</span>
                </div>
                <div style={card}>
                  <span style={cardLabel}>investigations</span>
                  <span style={bigNumber}>{fmtInt(stats.investigations)}</span>
                  <span style={caption}>trajectories exported</span>
                </div>
              </div>

              <ModuleBreakdown breakdown={stats.module_breakdown} />
              <CorpusMetadata stats={stats} />
            </>
          ) : (
            <div style={panel}>
              <span style={sectionTitle}>no corpus yet</span>
              <span style={detailNote}>
                {stats.detail ?? "no corpus yet -- build one from the header button."}
              </span>
              <div style={kvGrid}>
                <span style={kvLabel}>corpus dir</span>
                <span style={kvVal}>{stats.corpus_dir}</span>
              </div>
              <div>
                <button type="button" style={btnPrimary} onClick={() => setWizardOpen(true)} disabled={wizardOpen}>
                  build corpus
                </button>
              </div>
            </div>
          )}

          <div style={footerLine}>
            corpus output resolves to {stats.corpus_dir} &middot; export is god-tier only
          </div>
        </div>
      </div>
    );
  }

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
      <header
        style={{
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          gap: "var(--space-3)",
          padding: "var(--space-2) var(--space-4)",
          background: "var(--surface-chrome)",
          borderBottom: "1px solid var(--border)",
          fontSize: 13,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          color: "var(--text-muted)",
        }}
      >
        <span
          style={{
            width: 9,
            height: 9,
            borderRadius: 1,
            background: "var(--accent)",
            boxShadow: "0 0 7px var(--accent)",
          }}
        />
        <span style={{ fontFamily: "var(--font-display)", color: "var(--text-primary)", fontWeight: 400, letterSpacing: "0.16em" }}>
          admin &middot; platform corpus
        </span>
        <span style={{ color: "var(--text-faint)", textTransform: "none", letterSpacing: "0.04em" }}>
          trajectory &rarr; SFT/DPO export
        </span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => setWizardOpen(true)}
          disabled={wizardOpen}
          style={{ ...refreshBtn, borderColor: "var(--accent)", color: "var(--accent)" }}
        >
          build corpus
        </button>
        <button type="button" onClick={() => void q.refetch()} disabled={q.isFetching} style={refreshBtn}>
          {q.isFetching ? "refreshing\u2026" : "refresh"}
        </button>
      </header>

      <main style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{content}</main>
    </ConsoleWindow>
  );
}
