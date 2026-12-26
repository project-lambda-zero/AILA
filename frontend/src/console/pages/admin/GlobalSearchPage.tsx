/** Global search console over GET /search: query systems, sessions, and
 * module findings in one box, group the results by entity type, and hand each
 * group off to the existing window for that entity (systems registry,
 * sessions list, module findings page). */
import { useState } from "react";
import type { JSX } from "react";

import { useGlobalSearch } from "../../../api/admin";
import type { SearchResult } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { Panel, QueryState } from "../../ui";
import { AdminWindow, FAINT, Field, MONO, SubmitButton, actionRow, controlStyle } from "./kit";

/** Entity types the backend emits today (search.py): system rows, session
 * rows, and per-module findings. Anything unrecognized renders without a
 * link rather than guessing a window. */
const TYPE_LABELS = {
  system: "Systems",
  session: "Sessions",
  finding: "Findings",
} as const satisfies Record<string, string>;

type KnownType = keyof typeof TYPE_LABELS;

function isKnownType(t: string): t is KnownType {
  return t in TYPE_LABELS;
}

export default function GlobalSearchPage(props: ModulePageProps): JSX.Element {
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const search = useGlobalSearch(q, []);

  const openResult = (r: SearchResult): void => {
    if (!props.onOpenPage) return;
    if (r.entity_type === "system") props.onOpenPage("admin", "systems", "systems");
    else if (r.entity_type === "session") props.onOpenPage("admin", "sessions", "sessions");
    else if (r.entity_type === "finding" && r.module_id) props.onOpenPage(r.module_id, "findings", `${r.module_id} findings`);
  };

  const results = search.data?.results ?? [];
  const grouped = new Map<string, SearchResult[]>();
  for (const r of results) {
    const list = grouped.get(r.entity_type) ?? [];
    list.push(r);
    grouped.set(r.entity_type, list);
  }

  return (
    <AdminWindow page={props}>
      <form
        style={actionRow}
        onSubmit={(e) => {
          e.preventDefault();
          setQ(draft.trim());
        }}
      >
        <Field label="Search query">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Search systems, sessions, findings" maxLength={200} style={{ ...controlStyle, maxWidth: 560 }} />
        </Field>
        <SubmitButton label="Search" disabled={draft.trim() === ""} pending={search.isFetching} />
      </form>

      {q === "" ? (
        <div style={css(FAINT + "font-size:0.875rem;")}>Search across platform entities. Results group by type; open a result to inspect its window.</div>
      ) : (
        <>
          <QueryState loading={search.isLoading} error={search.error} empty={results.length === 0} emptyTitle="No search results" emptyText={`No results matched "${q}".`} onRetry={() => void search.refetch()} />
          {search.data ? (
            <span style={css(FAINT + MONO + "font-size:0.875rem;")}>
              {search.data.total} result{search.data.total === 1 ? "" : "s"}
            </span>
          ) : null}
          {[...grouped.entries()].map(([type, rows]) => (
            <Panel key={type} title={`${isKnownType(type) ? TYPE_LABELS[type] : type} (${rows.length})`}>
              <div style={css("display:flex;flex-direction:column;gap:4px;")}>
                {rows.map((r) => {
                  const canOpen = Boolean(props.onOpenPage) && (r.entity_type === "system" || r.entity_type === "session" || (r.entity_type === "finding" && Boolean(r.module_id)));
                  return (
                    <button
                      key={`${r.entity_type}:${r.entity_id}`}
                      type="button"
                      disabled={!canOpen}
                      aria-label={canOpen ? `Open ${r.title || r.entity_id}` : `${r.title || r.entity_id}; no destination available`}
                      onClick={() => openResult(r)}
                      style={css(
                        `display:flex;flex-direction:column;align-items:flex-start;gap:4px;width:100%;min-height:44px;text-align:left;border:0;border-bottom:1px solid var(--border-soft);background:transparent;padding:12px 4px;cursor:${canOpen ? "pointer" : "default"};min-width:0;font-size:0.875rem;`,
                      )}
                    >
                      <span style={css("font-size:0.875rem;font-weight:600;color:var(--text-primary);overflow-wrap:anywhere;")}>{r.title || r.entity_id}</span>
                      {r.snippet ? <span style={css("font-size:0.875rem;color:var(--text-muted);min-width:0;overflow-wrap:anywhere;")}>{r.snippet}</span> : null}
                      {r.module_id ? <span style={css(FAINT + MONO + "font-size:0.75rem;")}>{r.module_id}</span> : null}
                    </button>
                  );
                })}
              </div>
            </Panel>
          ))}
          <div style={actionRow}>
            <span style={css(FAINT + "font-size:0.875rem;")}>First 100 results shown; narrow the query for more precision.</span>
          </div>
        </>
      )}
    </AdminWindow>
  );
}
