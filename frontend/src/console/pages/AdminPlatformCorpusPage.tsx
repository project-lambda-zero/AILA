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
import type { JSX, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";

import { useIsGodTierAdmin } from "../../api/admin";
import { ApiError, apiFetch } from "../../api/client";
import { fetchTaskStatus } from "../../api/tasks";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { WindowChromeProps } from "../contract";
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

const sectionTitle = "font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground";
const cardGrid = "grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3";
const card = "min-w-0 gap-1 rounded-md bg-card/85 py-3";
const cardLabel = "font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground";
const bigNumber = "font-[var(--font-display)] text-3xl leading-none tabular-nums text-foreground";
const caption = "font-mono text-sm leading-relaxed text-muted-foreground";
const panel = "gap-3 rounded-md bg-card/85 py-3";
const footerLine = "border-t border-border pt-3 font-mono text-sm leading-relaxed tracking-[0.03em] text-muted-foreground";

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

function Panel({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <Card className={panel}>
      <CardHeader className="px-4"><CardTitle className={sectionTitle}>{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 px-4">{children}</CardContent>
    </Card>
  );
}

function MetricCard({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <Card className={card}>
      <CardHeader className="px-4"><CardTitle className={cardLabel}>{label}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-1 px-4">
        <span className={bigNumber}>{value}</span>
        <span className={caption}>{children}</span>
      </CardContent>
    </Card>
  );
}

function KvRows({ rows }: { rows: readonly (readonly [string, ReactNode])[] }): JSX.Element {
  return (
    <dl className="grid grid-cols-[minmax(140px,180px)_minmax(0,1fr)] content-start gap-x-4 gap-y-1 font-mono text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="tracking-[0.04em] text-muted-foreground">{label}</dt>
          <dd className="m-0 break-words tabular-nums text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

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
    <Panel title="manifest metadata">
      <KvRows rows={rows.map((r) => [r.label, r.value] as const)} />
      {stats.modules.length > 0 ? (
        <div className="flex flex-col gap-2">
          <span className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">modules in last export</span>
          <div className="flex flex-wrap gap-2">
            {stats.modules.map((m) => <Badge key={m} variant="secondary" className="font-mono">{m}</Badge>)}
          </div>
        </div>
      ) : null}
    </Panel>
  );
}

function ModuleBreakdown({ breakdown }: { breakdown: Record<string, number> }): JSX.Element {
  const rows = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  return (
    <Panel title="module breakdown">
      {rows.length === 0 ? (
        <Empty className="min-h-24 p-4"><EmptyHeader><EmptyTitle>No per-module rows recorded in this manifest.</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <div role="region" aria-label="Corpus module breakdown" tabIndex={0} className="min-w-0 max-w-[520px] overflow-x-auto rounded-md border border-border">
          <Table>
            <TableCaption className="mb-2 mt-0 text-left">Corpus module breakdown</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Module</TableHead>
                <TableHead scope="col" className="text-right">Rows</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(([mod, count]) => (
                <TableRow key={mod}>
                  <TableCell>{mod}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtInt(count)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function AdminPlatformCorpusPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;
  const qc = useQueryClient();
  const canBuild = useIsGodTierAdmin();

  const q = useQuery({
    queryKey: ["admin", "platform-corpus"],
    queryFn: () => apiFetch<CorpusStats>("/platform/eval/corpus/stats"),
    enabled: canBuild,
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

  const openWizard = (): void => {
    if (canBuild) setWizardOpen(true);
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
    enabled: canBuild && taskId !== null,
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
      <span className="flex items-center bg-primary px-3 font-bold tracking-[0.14em] text-primary-foreground">admin &middot; platform</span>
      <span className="flex items-center px-3 tracking-[0.03em] text-muted-foreground normal-case">GET /platform/eval/corpus/stats</span>
      <span className="flex-1" />
    </>
  );

  const wizard = wizardOpen ? (
    <Card className="gap-3 rounded-md border-primary bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <span className={sectionTitle}>build corpus</span>
        <span className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">step {step + 1} / 3</span>
      </div>

      {step === 0 ? (
        <div className="flex flex-col gap-3">
          <span className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">modules</span>
          <span className={caption}>select modules to export, or leave all off to use the configured platform.corpus_modules default.</span>
          <div className="flex flex-wrap gap-2">
            {candidateModules.map((m) => {
              const on = selectedModules.includes(m);
              return (
                <Button
                  key={m}
                  type="button"
                  size="sm"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  className="font-mono"
                  onClick={() => setSelectedModules((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]))}
                >
                  {m}
                </Button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="w-48 font-mono"
              aria-label="add module id"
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
            <Button type="button" variant="outline" onClick={addCustomModule} disabled={!customModule.trim()}>add</Button>
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="flex flex-col gap-3">
          <span className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">lookback window</span>
          <label className="flex flex-wrap items-center gap-2">
            <Checkbox checked={fullHistory} onCheckedChange={(checked) => setFullHistory(checked === true)} />
            <span className={caption}>full history (scan everything the outcome tables carry)</span>
          </label>
          {!fullHistory ? (
            <div className="flex flex-wrap items-center gap-3">
              <Input
                className="w-32 font-mono"
                aria-label="lookback days"
                type="number"
                min={1}
                max={3650}
                value={Number.isFinite(lookbackDays) ? String(lookbackDays) : ""}
                onChange={(e) => setLookbackDays(e.target.value === "" ? Number.NaN : Number(e.target.value))}
              />
              <span className={caption}>days back from now (1..3650)</span>
            </div>
          ) : null}
          {!lookbackValid ? (
            <Alert variant="destructive"><AlertTitle>lookback window must be an integer between 1 and 3650 days.</AlertTitle></Alert>
          ) : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-3">
          <span className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">review</span>
          <KvRows rows={[
            ["modules", selectedModules.length ? selectedModules.join(", ") : "configured default (platform.corpus_modules)"],
            ["lookback", fullHistory ? "full history" : `${lookbackDays} day${lookbackDays === 1 ? "" : "s"}`],
            ...(q.data?.corpus_dir ? [["resolved output path", q.data.corpus_dir] as const] : []),
          ]} />
          {running ? (
            <div className="flex items-center gap-2 font-mono text-sm tracking-[0.04em] text-foreground" aria-busy="true">
              <Spinner /><span>export task {pollStatus ?? "queued"}…</span>
            </div>
          ) : null}
          {submitError ? <Alert variant="destructive"><AlertTitle>Corpus export failed</AlertTitle><AlertDescription className="whitespace-pre-wrap break-words">{submitError}</AlertDescription></Alert> : null}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="outline" onClick={closeWizard} disabled={running}>cancel</Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => setStep((s) => s - 1)} disabled={step === 0 || running}>back</Button>
          {step < 2 ? (
            <Button type="button" onClick={() => setStep((s) => s + 1)} disabled={step === 1 && !lookbackValid}>next</Button>
          ) : (
            <Button type="button" onClick={() => { if (canBuild) exportMut.mutate(); }} disabled={!canBuild || running || !lookbackValid}>
              {running ? <Spinner aria-hidden="true" /> : null}
              {running ? "building…" : "build corpus"}
            </Button>
          )}
        </div>
      </div>
    </Card>
  ) : null;

  let content: JSX.Element;
  if (!canBuild) {
    content = (
      <Alert className="m-4">
        <AlertTitle>Platform administrator access required</AlertTitle>
        <AlertDescription>Corpus export is available only to platform administrators without a team scope.</AlertDescription>
      </Alert>
    );
  } else if (q.isPending) {
    content = (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground" aria-busy="true">
        <Spinner /><span>Loading corpus stats…</span>
      </div>
    );
  } else if (q.isError) {
    content = (
      <Alert variant="destructive" className="m-4">
        <AlertTitle>Could not load corpus stats</AlertTitle>
        <AlertDescription>{apiErrMessage(q.error)}</AlertDescription>
        <Button className="mt-2 w-fit" type="button" variant="ghost" size="sm" onClick={() => void q.refetch()}>Retry</Button>
      </Alert>
    );
  } else if (!q.data) {
    content = <Empty className="m-4"><EmptyHeader><EmptyTitle>No corpus stats returned.</EmptyTitle></EmptyHeader></Empty>;
  } else {
    const stats = q.data;
    content = (
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="flex flex-col gap-4 p-4">
          {wizard}

          {stats.has_corpus ? (
            <>
              <div className={cardGrid}>
                <MetricCard label="sft rows" value={fmtInt(stats.sft_count)}>supervised fine-tune examples</MetricCard>
                <MetricCard label="dpo rows" value={fmtInt(stats.dpo_count)}>preference-pair examples</MetricCard>
                <MetricCard label="investigations" value={fmtInt(stats.investigations)}>trajectories exported</MetricCard>
              </div>

              <ModuleBreakdown breakdown={stats.module_breakdown} />
              <CorpusMetadata stats={stats} />
            </>
          ) : (
            <Panel title="no corpus yet">
              <span className="font-mono text-sm leading-relaxed text-muted-foreground">
                {stats.detail ?? "No corpus has been exported yet."}
              </span>
              <KvRows rows={[["corpus dir", stats.corpus_dir]]} />
            </Panel>
          )}

          <div className={footerLine}>
            {stats.corpus_dir ? <>resolved output path: {stats.corpus_dir} &middot; </> : null}
            export is god-tier only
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
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-2 text-sm uppercase tracking-[0.12em] text-muted-foreground">
        <span className="size-2.5 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" aria-hidden="true" />
        <span className="font-[var(--font-display)] tracking-[0.16em] text-foreground">admin &middot; platform corpus</span>
        <span className="normal-case tracking-[0.04em] text-muted-foreground">trajectory &rarr; SFT/DPO export</span>
        <span className="flex-1" />
        <Button type="button" onClick={openWizard} disabled={!canBuild || wizardOpen}>build corpus</Button>
        <Button type="button" variant="outline" onClick={() => void q.refetch()} disabled={!canBuild || q.isFetching}>
          {q.isFetching ? <Spinner aria-hidden="true" /> : null}
          {q.isFetching ? "refreshing…" : "refresh"}
        </Button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">{content}</main>
    </ConsoleWindow>
  );
}
