/** Knowledge-retrieval benchmarks and scored sweep runs. This is deliberately
 * separate from prompt/agent evaluation: rows come only from the
 * /platform/retrieval-eval read API and reports open without leaving the page. */
import { useState } from "react";
import type { JSX } from "react";

import { useRetrievalBenchmarks, useRetrievalRuns } from "../../../api/platformAdmin";
import type { RetrievalBenchmark, RetrievalRun } from "../../../api/platformAdmin";
import { StructuredData } from "../../StructuredData";
import type { ModulePageProps } from "../../contract";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "../badges";
import { AdminWindow, Field, KvGrid, QueryState, Section, SubmitButton, Table, fmtTime } from "./kit";

const PAGE_SIZE = 50;
const VERDICTS = ["pass", "fail", "baseline_only"] as const;

function verdictBadge(verdict: string): JSX.Element {
  return <StatusBadge value={verdict.replaceAll("_", " ")} tone={verdict === "pass" ? "ok" : verdict === "fail" ? "err" : "muted"} />;
}

function OffsetPager({ label, offset, count, total, pageSize, fetching, onOffset }: {
  label: string;
  offset: number;
  count: number;
  total: number;
  pageSize: number;
  fetching: boolean;
  onOffset: (offset: number) => void;
}): JSX.Element {
  const page = Math.floor(offset / pageSize) + 1;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Previous ${label} page`}
        disabled={offset === 0 || fetching}
        onClick={() => onOffset(Math.max(0, offset - pageSize))}
      >
        Previous
      </Button>
      <span className="font-mono text-xs text-muted-foreground">
        page {page} of {pages} · {total === 0 ? 0 : offset + 1}–{Math.min(offset + count, total)} of {total}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Next ${label} page`}
        disabled={offset + count >= total || fetching}
        onClick={() => onOffset(offset + pageSize)}
      >
        Next
      </Button>
    </div>
  );
}

export default function RetrievalEvaluationPage(props: ModulePageProps): JSX.Element {
  const [benchmarkKeyDraft, setBenchmarkKeyDraft] = useState("");
  const [benchmarkFilters, setBenchmarkFilters] = useState({ key: "", offset: 0 });
  const benchmarksQ = useRetrievalBenchmarks({ ...benchmarkFilters, limit: PAGE_SIZE });

  const [runKeyDraft, setRunKeyDraft] = useState("");
  const [runBenchmarkDraft, setRunBenchmarkDraft] = useState("");
  const [runVerdictDraft, setRunVerdictDraft] = useState("");
  const [runFilters, setRunFilters] = useState({ key: "", benchmarkId: "", verdict: "", offset: 0 });
  const runsQ = useRetrievalRuns({ ...runFilters, limit: PAGE_SIZE });
  const [openRunId, setOpenRunId] = useState<string | null>(null);

  const benchmarks = benchmarksQ.data?.items ?? [];
  const runs = runsQ.data?.items ?? [];
  const openedRun = runs.find((run) => run.id === openRunId) ?? null;

  const benchmarkColumns = [
    { label: "benchmark", cell: (benchmark: RetrievalBenchmark) => (
      <div className="flex flex-col gap-0.5">
        <span className="font-medium text-foreground">{benchmark.name}</span>
        <span className="font-mono text-xs text-muted-foreground">{benchmark.key}</span>
      </div>
    ) },
    { label: "k", cell: (benchmark: RetrievalBenchmark) => benchmark.k, numeric: true },
    { label: "cases", cell: (benchmark: RetrievalBenchmark) => benchmark.case_count, numeric: true },
    { label: "created by", cell: (benchmark: RetrievalBenchmark) => benchmark.created_by },
    { label: "created", cell: (benchmark: RetrievalBenchmark) => fmtTime(benchmark.created_at) },
    { label: "runs", cell: (benchmark: RetrievalBenchmark) => (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setRunBenchmarkDraft(benchmark.id);
          setRunFilters((current) => ({ ...current, benchmarkId: benchmark.id, offset: 0 }));
          setOpenRunId(null);
        }}
      >
        View runs for {benchmark.name}
      </Button>
    ) },
  ] as const;

  const runColumns = [
    { label: "created", cell: (run: RetrievalRun) => fmtTime(run.created_at) },
    { label: "key", cell: (run: RetrievalRun) => run.key },
    { label: "candidate", cell: (run: RetrievalRun) => run.candidate_label },
    { label: "baseline", cell: (run: RetrievalRun) => run.baseline_label ?? "—" },
    { label: "verdict", cell: (run: RetrievalRun) => verdictBadge(run.verdict) },
    { label: "actor", cell: (run: RetrievalRun) => run.actor },
    { label: "report", cell: (run: RetrievalRun) => (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpenRunId(run.id)}>
        Open report for {run.candidate_label}
      </Button>
    ) },
  ] as const;

  return (
    <AdminWindow page={props}>
      <p className="m-0 max-w-4xl text-sm leading-relaxed text-muted-foreground">
        Retrieval evaluation measures knowledge-search quality. Prompt and agent benchmark runs remain in Eval benchmarks; this surface only reads registered retrieval benchmarks and their scored sweep reports.
      </p>

      <Section title="retrieval benchmarks">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setBenchmarkFilters({ key: benchmarkKeyDraft.trim(), offset: 0 });
          }}
        >
          <Field label="benchmark key">
            <Input className="w-[min(360px,100%)]" value={benchmarkKeyDraft} onChange={(event) => setBenchmarkKeyDraft(event.target.value)} placeholder="all benchmark keys" />
          </Field>
          <SubmitButton label="filter benchmarks" disabled={false} pending={benchmarksQ.isFetching} />
        </form>
        <QueryState
          loading={benchmarksQ.isLoading}
          error={benchmarksQ.error}
          empty={benchmarksQ.data !== undefined && benchmarks.length === 0}
          emptyText="No retrieval benchmarks match this key."
          onRetry={() => void benchmarksQ.refetch()}
        />
        {benchmarks.length > 0 ? (
          <Table rows={benchmarks} columns={benchmarkColumns} rowKey={(benchmark) => benchmark.id} caption="Registered knowledge-retrieval benchmarks" />
        ) : null}
        {benchmarksQ.data ? (
          <OffsetPager
            label="retrieval benchmarks"
            offset={benchmarksQ.data.offset}
            count={benchmarks.length}
            total={benchmarksQ.data.total}
            pageSize={benchmarksQ.data.limit}
            fetching={benchmarksQ.isFetching}
            onOffset={(offset) => setBenchmarkFilters((current) => ({ ...current, offset }))}
          />
        ) : null}
      </Section>

      <Section title="retrieval runs and verdicts">
        <form
          className="grid gap-3 lg:grid-cols-[minmax(160px,1fr)_minmax(200px,1fr)_minmax(150px,0.6fr)_auto] lg:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setRunFilters({
              key: runKeyDraft.trim(),
              benchmarkId: runBenchmarkDraft.trim(),
              verdict: runVerdictDraft,
              offset: 0,
            });
            setOpenRunId(null);
          }}
        >
          <Field label="run key">
            <Input value={runKeyDraft} onChange={(event) => setRunKeyDraft(event.target.value)} placeholder="all run keys" />
          </Field>
          <Field label="benchmark id">
            <Input value={runBenchmarkDraft} onChange={(event) => setRunBenchmarkDraft(event.target.value)} placeholder="all benchmarks" />
          </Field>
          <Field label="verdict">
            <select
              className="h-8 min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground"
              value={runVerdictDraft}
              onChange={(event) => setRunVerdictDraft(event.target.value)}
            >
              <option value="">all verdicts</option>
              {VERDICTS.map((verdict) => <option key={verdict} value={verdict}>{verdict.replaceAll("_", " ")}</option>)}
            </select>
          </Field>
          <SubmitButton label="filter runs" disabled={false} pending={runsQ.isFetching} />
        </form>
        <QueryState
          loading={runsQ.isLoading}
          error={runsQ.error}
          empty={runsQ.data !== undefined && runs.length === 0}
          emptyText="No retrieval runs match these filters."
          onRetry={() => void runsQ.refetch()}
        />
        {runs.length > 0 ? (
          <Table rows={runs} columns={runColumns} rowKey={(run) => run.id} caption="Scored retrieval runs, newest first" />
        ) : null}
        {runsQ.data ? (
          <OffsetPager
            label="retrieval runs"
            offset={runsQ.data.offset}
            count={runs.length}
            total={runsQ.data.total}
            pageSize={runsQ.data.limit}
            fetching={runsQ.isFetching}
            onOffset={(offset) => setRunFilters((current) => ({ ...current, offset }))}
          />
        ) : null}
      </Section>

      <Dialog open={openedRun !== null} onOpenChange={(open) => { if (!open) setOpenRunId(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl" aria-label="Retrieval run report">
          {openedRun ? (
            <>
              <DialogHeader>
                <DialogTitle>Retrieval report · {openedRun.candidate_label}</DialogTitle>
                <DialogDescription>Run {openedRun.id} against benchmark {openedRun.benchmark_id}.</DialogDescription>
              </DialogHeader>
              <KvGrid rows={[
                ["run key", openedRun.key],
                ["candidate", openedRun.candidate_label],
                ["baseline", openedRun.baseline_label ?? "—"],
                ["verdict", verdictBadge(openedRun.verdict)],
                ["actor", openedRun.actor],
                ["created", fmtTime(openedRun.created_at)],
              ]} />
              <section className="flex min-w-0 flex-col gap-2">
                <h3 className="m-0 font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">candidate and baseline report</h3>
                {Object.keys(openedRun.report).length > 0
                  ? <StructuredData value={openedRun.report} label="Retrieval evaluation report" detail />
                  : <span className="text-sm text-muted-foreground">No report payload recorded.</span>}
              </section>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </AdminWindow>
  );
}
