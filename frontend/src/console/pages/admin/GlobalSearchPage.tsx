/** Global search console over GET /search: query systems, sessions, module
 * findings, malware targets, and VR investigations in one box, group the
 * results by entity type, and open each result in the existing window for that
 * record (systems registry, sessions list, findings page, malware target
 * detail, VR x-ray). */
import { useState } from "react";
import type { JSX } from "react";

import { useGlobalSearch } from "../../../api/admin";
import type { SearchResult } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { formatConsolePageUrl } from "../../pageHistory";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminWindow, QueryState, Section, SubmitButton } from "./kit";

/** Entity types the backend emits (search.py): system rows, session rows,
 * per-module findings, malware targets (module_id `malware`), and VR
 * investigations (module_id `vr`). Anything unrecognized renders without a
 * link rather than guessing a window. */
const TYPE_LABELS = {
  system: "systems",
  session: "sessions",
  finding: "findings",
  target: "targets",
  investigation: "investigations",
} as const satisfies Record<string, string>;

type KnownType = keyof typeof TYPE_LABELS;

function isKnownType(t: string): t is KnownType {
  return t in TYPE_LABELS;
}

/** Window a search hit opens: the registered page, its window label, and the
 * record id the window is bound to (null when the page is not record-bound). */
interface OpenRoute {
  moduleKey: string;
  section: string;
  label: string;
  investigationId: string | null;
}

/** Existing window for a hit, or null when the hit has no owning window.
 * Module-owned hits open only when their `module_id` names the owning module,
 * so a hit without `module_id` renders without a link. */
function routeFor(r: SearchResult): OpenRoute | null {
  if (r.entity_type === "system") return { moduleKey: "admin", section: "systems", label: "systems", investigationId: r.entity_id };
  if (r.entity_type === "user") return { moduleKey: "admin", section: "users", label: "users", investigationId: r.entity_id };
  if (r.entity_type === "connector") return { moduleKey: "admin", section: "mcp-instances", label: "MCP instances", investigationId: r.entity_id };
  if (r.entity_type === "campaign" && r.module_id === "pentest") return { moduleKey: "pentest", section: "campaigns", label: "campaigns", investigationId: r.entity_id };
  if (r.entity_type === "session") return { moduleKey: "admin", section: "sessions", label: "sessions", investigationId: r.entity_id };
  if (r.entity_type === "finding" && r.module_id) return { moduleKey: r.module_id, section: "findings", label: `${r.module_id} findings`, investigationId: r.entity_id };
  if (r.entity_type === "target" && r.module_id === "malware") return { moduleKey: "malware", section: "targets", label: r.title || r.entity_id, investigationId: r.entity_id };
  if (r.entity_type === "investigation" && r.module_id === "vr") return { moduleKey: "vr", section: "xray", label: "x-ray", investigationId: r.entity_id };
  return null;
}

function routeHref(route: OpenRoute): string {
  const baseSection = route.section.split(":", 1)[0] ?? route.section;
  return formatConsolePageUrl(window.location, {
    module: route.moduleKey,
    registryKey: `${route.moduleKey}:${baseSection}`,
    section: route.section,
    investigationId: route.investigationId,
  });
}

export default function GlobalSearchPage(props: ModulePageProps): JSX.Element {
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const search = useGlobalSearch(q, []);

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
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(draft.trim());
        }}
      >
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
          <span>query</span>
          <Input className="w-[min(380px,100%)]" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="search systems, users, sessions, campaigns, connectors" maxLength={200} />
        </label>
        <SubmitButton label="search" disabled={draft.trim() === ""} pending={search.isFetching} />
      </form>

      {q === "" ? (
        <div className="text-sm text-muted-foreground">Search across platform entities. Results group by type; click a result to open its window.</div>
      ) : (
        <>
          <QueryState loading={search.isLoading} error={search.error} empty={results.length === 0} emptyText={`no results for "${q}"`} />
          {search.data ? (
            <span className="font-mono text-xs text-muted-foreground">
              {search.data.total} result{search.data.total === 1 ? "" : "s"}
            </span>
          ) : null}
          {[...grouped.entries()].map(([type, rows]) => (
            <Section key={type} title={`${isKnownType(type) ? TYPE_LABELS[type] : type} (${rows.length})`}>
              <div className="flex flex-col gap-1">
                {rows.map((r) => {
                  const route = routeFor(r);
                  const content = (
                    <>
                      <span className="shrink-0 font-mono text-sm text-foreground">{r.title || r.entity_id}</span>
                      {r.snippet ? <span className="min-w-0 break-words text-sm text-muted-foreground">{r.snippet}</span> : null}
                      <span className="flex-1" />
                      {r.module_id ? <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.module_id}</span> : null}
                    </>
                  );
                  const resultClass = "flex h-auto min-h-8 w-full min-w-0 items-center justify-start gap-3 whitespace-normal rounded-none border-b border-border px-1 py-2 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring";
                  if (route) {
                    return (
                      <a
                        key={`${r.entity_type}:${r.entity_id}`}
                        href={routeHref(route)}
                        className={resultClass}
                        onClick={(event) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                          event.preventDefault();
                          props.onOpenPage?.(route.moduleKey, route.section, route.label, route.investigationId);
                        }}
                      >
                        {content}
                      </a>
                    );
                  }
                  if (r.entity_type === "connection") {
                    return (
                      <Button
                        key={`${r.entity_type}:${r.entity_id}`}
                        type="button"
                        variant="ghost"
                        onClick={() => props.onOpenSettings?.("connectors")}
                        className={resultClass}
                      >
                        {content}
                      </Button>
                    );
                  }
                  return (
                    <div key={`${r.entity_type}:${r.entity_id}`} className={resultClass}>
                      {content}
                      <span className="shrink-0 text-xs text-muted-foreground">No detail view available</span>
                    </div>
                  );
                })}
              </div>
            </Section>
          ))}
          {search.data && search.data.total > results.length ? (
            <div className="text-sm text-muted-foreground">Showing {results.length} of {search.data.total} results; narrow the query for more precision.</div>
          ) : null}
        </>
      )}
    </AdminWindow>
  );
}
