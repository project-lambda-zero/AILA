/** The knowledge SEARCH panel: POST /platform/knowledge/search with the
 * namespace-prefix and top-k controls, backed by the mutation hook. */

import { useState } from "react";
import type { ChangeEvent, FormEvent, JSX } from "react";

import { useKnowledgeSearch } from "../../../api/knowledge";
import type { KnowledgeHit } from "../../../api/knowledge";
import { Panel, QueryState } from "../../ui";
import { ContentBody, fmtScore } from "./helpers";

interface SearchState {
  query: string;
  namespacePrefix: string;
  topK: number;
}

export function SearchPanel(): JSX.Element {
  const [state, setState] = useState<SearchState>({
    query: "",
    namespacePrefix: "",
    topK: 10,
  });
  const search = useKnowledgeSearch();

  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    const query = state.query.trim();
    if (query === "") return;
    const topK = Number.isFinite(state.topK) && state.topK > 0 ? Math.min(state.topK, 100) : 10;
    const body: { query: string; top_k: number; namespace_prefix?: string } = { query, top_k: topK };
    const namespacePrefix = state.namespacePrefix.trim();
    if (namespacePrefix !== "") body.namespace_prefix = namespacePrefix;
    search.mutate(body);
  };

  return (
    <Panel
      title="Search"
      status={search.data ? `${search.data.length} ${search.data.length === 1 ? "hit" : "hits"}` : undefined}
    >
      <form onSubmit={submit} className="knowledge-stack">
        <label className="knowledge-field">
          <span>Query</span>
          <input
            className="knowledge-input"
            type="text"
            value={state.query}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setState((current) => ({ ...current, query: event.target.value }))}
            placeholder="What should the corpus surface?"
            autoComplete="off"
          />
        </label>
        <div className="knowledge-search-controls">
          <label className="knowledge-field">
            <span>Namespace prefix (optional)</span>
            <input
              className="knowledge-input"
              type="text"
              value={state.namespacePrefix}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setState((current) => ({ ...current, namespacePrefix: event.target.value }))}
              placeholder="For example, vulnerability/"
              autoComplete="off"
            />
          </label>
          <label className="knowledge-field">
            <span>Top K</span>
            <input
              className="knowledge-input"
              type="number"
              min={1}
              max={100}
              value={state.topK}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const parsed = Number.parseInt(event.target.value, 10);
                setState((current) => ({ ...current, topK: Number.isFinite(parsed) ? parsed : 10 }));
              }}
            />
          </label>
          <button type="submit" className="knowledge-button knowledge-button--primary" disabled={state.query.trim() === "" || search.isPending}>
            {search.isPending ? "Searching…" : "Search"}
          </button>
        </div>
      </form>

      <div className="knowledge-search-results">
        {search.isPending ? (
          <QueryState loading />
        ) : search.isError ? (
          <QueryState
            error={search.error}
            onRetry={search.variables ? () => search.mutate(search.variables) : undefined}
          />
        ) : search.data ? (
          <QueryState
            empty={search.data.length === 0}
            emptyTitle="No matching entries"
            emptyText="No entries cleared the retrieval floor. Try a broader query or namespace."
          >
            <div className="knowledge-stack">{search.data.map((hit) => <HitCard key={hit.id} hit={hit} />)}</div>
          </QueryState>
        ) : (
          <p className="knowledge-note">Enter a query to retrieve relevant corpus entries. Results and their full content will appear here.</p>
        )}
      </div>
    </Panel>
  );
}

function HitCard({ hit }: { hit: KnowledgeHit }): JSX.Element {
  const headingId = `knowledge-hit-${hit.id}`;
  const scoreId = `${headingId}-score`;
  return (
    <article className="knowledge-hit" aria-labelledby={headingId}>
      <div className="knowledge-hit-header">
        <h3 id={headingId} aria-describedby={scoreId}>{hit.namespace || "Unscoped entry"}</h3>
        <output
          id={scoreId}
          className="knowledge-chip knowledge-chip--score"
          htmlFor={headingId}
          aria-label={`Retrieval score: ${fmtScore(hit.score)}`}
        >
          Retrieval score: {fmtScore(hit.score)}
        </output>
        {hit.source_type ? <span className="knowledge-chip knowledge-chip--accent">{hit.source_type}</span> : null}
        {hit.model_id ? <span className="knowledge-chip">Model {hit.model_id}</span> : null}
        <span className="knowledge-hit-id">Entry {hit.id}</span>
      </div>
      <ContentBody text={hit.content ?? ""} />
    </article>
  );
}
