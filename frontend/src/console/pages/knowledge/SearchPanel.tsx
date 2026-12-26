/** The knowledge SEARCH panel: POST /platform/knowledge/search with the
 * namespace-prefix and top-k controls, backed by the mutation hook. */

import { useState } from "react";
import type { FormEvent, JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useKnowledgeSearch } from "../../../api/knowledge";
import type { KnowledgeHit } from "../../../api/knowledge";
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
    <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <header className="flex h-8 flex-none items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">search</span>
        <span className="flex-1" />
        <span className="normal-case tracking-[0.04em]">
          {search.data ? `${search.data.length} hit${search.data.length === 1 ? "" : "s"}` : ""}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        <form onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knowledge-search-query">Query</FieldLabel>
              <Input
                id="knowledge-search-query"
                value={state.query}
                onChange={(event) => setState((current) => ({ ...current, query: event.target.value }))}
                placeholder="what should the corpus surface?"
                autoComplete="off"
              />
            </Field>
            <div className="grid grid-cols-[1fr_120px_auto] items-end gap-2">
              <Field>
                <FieldLabel htmlFor="knowledge-search-namespace">Namespace prefix (optional)</FieldLabel>
                <Input
                  id="knowledge-search-namespace"
                  value={state.namespacePrefix}
                  onChange={(event) => setState((current) => ({ ...current, namespacePrefix: event.target.value }))}
                  placeholder="e.g. vulnerability/"
                  autoComplete="off"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="knowledge-search-top-k">Top K</FieldLabel>
                <Input
                  id="knowledge-search-top-k"
                  type="number"
                  min={1}
                  max={100}
                  value={state.topK}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    setState((current) => ({ ...current, topK: Number.isFinite(parsed) ? parsed : 10 }));
                  }}
                />
              </Field>
              <Button type="submit" disabled={state.query.trim() === "" || search.isPending}>
                {search.isPending ? "Searching…" : "Search"}
              </Button>
            </div>
          </FieldGroup>
        </form>

        {search.isPending ? (
          <div className="flex flex-1 items-center justify-center gap-2 p-5 text-muted-foreground" role="status">
            <Spinner aria-hidden="true" /> <span>routing query…</span>
          </div>
        ) : search.isError ? (
          <div className="flex flex-col items-start gap-2">
            <Alert variant="destructive">
              <AlertTitle>Knowledge search failed</AlertTitle>
              <AlertDescription>{search.error instanceof Error ? search.error.message : "request error"}</AlertDescription>
            </Alert>
            <Button
              variant="outline"
              size="sm"
              disabled={!search.variables || search.isPending}
              onClick={() => { if (search.variables) search.mutate(search.variables); }}
            >
              Retry search
            </Button>
          </div>
        ) : search.data ? (
          search.data.length === 0 ? (
            <Empty><EmptyHeader><EmptyTitle>no entries cleared the retrieval floor for this query.</EmptyTitle></EmptyHeader></Empty>
          ) : (
            <div className="flex flex-col gap-2.5">{search.data.map((hit) => <HitCard key={hit.id} hit={hit} />)}</div>
          )
        ) : (
          <Empty><EmptyHeader><EmptyTitle>enter a query above to route the corpus.</EmptyTitle></EmptyHeader></Empty>
        )}
      </div>
    </section>
  );
}

function HitCard({ hit }: { hit: KnowledgeHit }): JSX.Element {
  const headingId = `knowledge-hit-${hit.id}`;
  const scoreId = `${headingId}-score`;
  const score = `Retrieval score: ${fmtScore(hit.score)}`;
  return (
    <article aria-labelledby={headingId} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border border-l-2 border-l-primary bg-card/60 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="outline"
          title="post-routing similarity score"
          aria-label={score}
          render={<output id={scoreId} htmlFor={headingId} />}
        >
          {score}
        </Badge>
        <h3 id={headingId} aria-describedby={scoreId} className="m-0 text-sm font-medium">{hit.namespace || "Unscoped entry"}</h3>
        {hit.source_type ? <Badge>{hit.source_type}</Badge> : null}
        {hit.model_id ? <Badge variant="outline">model {hit.model_id}</Badge> : null}
        <span className="flex-1" />
        <span className="font-mono text-xs text-muted-foreground">Entry {hit.id}</span>
      </div>
      <ContentBody text={hit.content ?? ""} />
    </article>
  );
}
