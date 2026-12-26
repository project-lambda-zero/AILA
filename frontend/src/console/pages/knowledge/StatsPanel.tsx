/** The knowledge CORPUS STATS panel: GET /platform/knowledge/stats with the
 * headline figures and the per-dimension bucket bars. */

import { useMemo } from "react";
import type { JSX } from "react";

import { useKnowledgeStats } from "../../../api/knowledge";
import type { KnowledgeBucket } from "../../../api/knowledge";
import { Panel, QueryState } from "../../ui";
import { fmtInt } from "./helpers";

export function StatsPanel(): JSX.Element {
  const stats = useKnowledgeStats();

  return (
    <Panel title="Corpus statistics">
      <QueryState
        loading={stats.isLoading}
        error={stats.isError ? stats.error : null}
        empty={!stats.isLoading && !stats.isError && !stats.data}
        emptyTitle="No corpus statistics"
        emptyText="Statistics appear after knowledge entries are ingested."
        onRetry={() => void stats.refetch()}
      >
        {stats.data ? (
          <>
            <div className="knowledge-stat-grid">
              <div className="knowledge-stat">
                <span className="knowledge-stat-value">{fmtInt(stats.data.total_entries)}</span>
                <span className="knowledge-stat-label">Total entries</span>
              </div>
              <div className="knowledge-stat">
                <span className="knowledge-stat-value">{fmtInt(stats.data.edge_count)}</span>
                <span className="knowledge-stat-label">Knowledge edges</span>
              </div>
            </div>
            <BucketPanel label="By namespace" buckets={stats.data.by_namespace} />
            <BucketPanel label="By source type" buckets={stats.data.by_source_type} />
            <BucketPanel label="By model" buckets={stats.data.by_model} />
          </>
        ) : null}
      </QueryState>
    </Panel>
  );
}

function BucketPanel({ label, buckets }: { label: string; buckets: KnowledgeBucket[] }): JSX.Element {
  const max = useMemo(() => buckets.reduce((current, bucket) => Math.max(bucket.count, current), 0), [buckets]);
  return (
    <section className="knowledge-bucket" aria-label={label}>
      <h3>{label}</h3>
      {buckets.length === 0 ? (
        <p className="knowledge-note">No entries in this dimension.</p>
      ) : (
        buckets.map((bucket) => {
          const pct = max > 0 ? Math.max(2, Math.round((bucket.count / max) * 100)) : 0;
          return (
            <div key={bucket.key} className="knowledge-bucket-row">
              <span className="knowledge-bucket-label">{bucket.key || "Unspecified"}</span>
              <span className="knowledge-bucket-count">{fmtInt(bucket.count)}</span>
              <div className="knowledge-bar-track" aria-hidden="true">
                <div style={{ height: "100%", width: `${pct}%`, background: "var(--accent)" }} />
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}
