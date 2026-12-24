/** The knowledge CORPUS STATS panel: GET /platform/knowledge/stats with the
 * headline figures and the per-dimension bucket bars. */

import { useMemo } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useKnowledgeStats } from "../../../api/knowledge";
import type { KnowledgeBucket } from "../../../api/knowledge";
import { fmtInt } from "./helpers";

export function StatsPanel(): JSX.Element {
  const stats = useKnowledgeStats();

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <header className="flex h-8 flex-none items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">corpus stats</span>
      </header>
      <div
        className="min-h-0 flex-1 overflow-auto p-3 focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
        role="region"
        aria-label="Corpus statistics"
        tabIndex={0}
      >
        {stats.isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-muted-foreground" role="status">
            <Spinner aria-hidden="true" /> <span>loading corpus stats…</span>
          </div>
        ) : stats.isError ? (
          <div className="flex flex-col items-start gap-2">
            <Alert variant="destructive">
              <AlertTitle>Could not load knowledge stats</AlertTitle>
              <AlertDescription>{stats.error instanceof Error ? stats.error.message : "request failed"}</AlertDescription>
            </Alert>
            <Button variant="outline" size="sm" disabled={stats.isFetching} onClick={() => void stats.refetch()}>
              Retry stats query
            </Button>
          </div>
        ) : !stats.data ? (
          <Empty><EmptyHeader><EmptyTitle>no stats returned.</EmptyTitle></EmptyHeader></Empty>
        ) : (
          <div className="flex min-w-0 flex-col gap-3.5">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-muted/30 p-3">
                <span className="font-mono text-[22px] text-primary">{fmtInt(stats.data.total_entries)}</span>
                <span className="text-xs uppercase tracking-[0.14em] text-muted-foreground">total entries</span>
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-muted/30 p-3">
                <span className="font-mono text-[22px] text-primary">{fmtInt(stats.data.edge_count)}</span>
                <span className="text-xs uppercase tracking-[0.14em] text-muted-foreground">knowledge edges</span>
              </div>
            </div>
            <BucketPanel label="by namespace" buckets={stats.data.by_namespace} />
            <BucketPanel label="by source type" buckets={stats.data.by_source_type} />
            <BucketPanel label="by model" buckets={stats.data.by_model} />
          </div>
        )}
      </div>
    </section>
  );
}

function BucketPanel({ label, buckets }: { label: string; buckets: KnowledgeBucket[] }): JSX.Element {
  const max = useMemo(() => buckets.reduce((m, b) => (b.count > m ? b.count : m), 0), [buckets]);
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-xs uppercase tracking-[0.14em] text-muted-foreground">{label}</h3>
      {buckets.length === 0 ? (
        <div className="text-[13px] text-muted-foreground">— empty —</div>
      ) : (
        <div>
          {buckets.map((bucket) => {
            const pct = max > 0 ? Math.max(2, Math.round((bucket.count / max) * 100)) : 0;
            return (
              <div key={bucket.key} className="grid grid-cols-[1fr_40px_90px] items-center gap-2 py-0.5 font-mono text-[13px]">
                <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={bucket.key}>
                  {bucket.key || "—"}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">{fmtInt(bucket.count)}</span>
                <div className="relative h-1.5 overflow-hidden rounded-sm border border-border bg-muted" aria-hidden="true">
                  <div className="absolute inset-y-0 left-0 bg-primary/60" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
