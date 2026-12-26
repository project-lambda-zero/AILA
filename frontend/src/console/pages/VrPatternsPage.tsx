import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ChangeEvent, FormEvent, JSX } from "react";

import { apiFetch } from "../../api/client";
import { fetchFieldOptions } from "../../api/mutations";
import type { FieldOption } from "../../api/mutations";
import { asRecord } from "../../api/parse";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { css } from "../css";
import { Dialog, Panel, QueryState } from "../ui";
import { StatusBadge } from "./badges";
import { PAGE_CONFIGS } from "./configs";
import DataPage from "./DataPage";

const CTL =
  "min-height:var(--control-h);width:100%;box-sizing:border-box;padding:var(--space-2) var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);";
const LABEL = "font-size:var(--text-body);font-weight:var(--weight-medium);color:var(--text-primary);";
const FORM_GRID = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:var(--space-3);";

/** One `/vr/patterns/applicable` result: the pattern plus its retrieval score
 * and the signals that matched it. */
interface Ranked {
  pattern: Record<string, unknown>;
  score: number;
  matched_by: string[];
}

function toRanked(raw: unknown): Ranked[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r) => {
    const rec = asRecord(r) ?? {};
    return {
      pattern: asRecord(rec["pattern"]) ?? {},
      score: typeof rec["score"] === "number" ? (rec["score"] as number) : 0,
      matched_by: Array.isArray(rec["matched_by"]) ? (rec["matched_by"] as unknown[]).map((m) => String(m)) : [],
    };
  });
}

/** Modal tool over `GET /vr/patterns/applicable`: the operator picks a
 * workspace + free-text question (plus optional target_kind / primary_language
 * / k) and sees the ranked patterns the retrieval gate would surface to an
 * agent. Read-only -- it never mutates a pattern. */
function ApplicablePreview({ onClose }: { onClose: () => void }): JSX.Element {
  const wsQ = useQuery<FieldOption[]>({
    queryKey: ["vr-workspaces-options"],
    queryFn: () => fetchFieldOptions({ endpoint: "/vr/workspaces", valueField: "id", labelField: "name" }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const workspaces = wsQ.data ?? [];

  const [workspaceId, setWorkspaceId] = useState("");
  const [query, setQuery] = useState("");
  const [targetKind, setTargetKind] = useState("");
  const [primaryLanguage, setPrimaryLanguage] = useState("");
  const [k, setK] = useState("5");
  const [results, setResults] = useState<Ranked[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canRun = workspaceId !== "" && query.trim() !== "" && !running;

  const runPreview = async (): Promise<void> => {
    if (!canRun) return;
    setRunning(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("workspace_id", workspaceId);
      params.set("query", query.trim());
      if (targetKind.trim() !== "") params.set("target_kind", targetKind.trim());
      if (primaryLanguage.trim() !== "") params.set("primary_language", primaryLanguage.trim());
      params.set("k", k.trim() === "" ? "5" : k.trim());
      const raw = await apiFetch<unknown>(`/vr/patterns/applicable?${params.toString()}`);
      setResults(toRanked(raw));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview request failed.");
    } finally {
      setRunning(false);
    }
  };

  const run = (e: FormEvent): void => {
    e.preventDefault();
    void runPreview();
  };

  return (
    <Dialog title="Applicable patterns preview" onClose={onClose} wide>
      <form onSubmit={run} style={css("display:flex;flex-direction:column;gap:var(--space-3);padding-bottom:var(--space-4);border-bottom:1px solid var(--border-soft);")}>
        <p style={css("margin:0;max-width:var(--content-measure);font-size:var(--text-prose);color:var(--text-muted);line-height:var(--line-height-body);")}>
          Simulate the retrieval gate an agent uses. Only active patterns in the workspace, team, and global scope chain are ranked.
        </p>
        {wsQ.isError ? <QueryState error={wsQ.error} onRetry={() => { void wsQ.refetch(); }} /> : null}
        <div style={css(FORM_GRID)}>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(LABEL)}>Workspace</span>
            <select
              value={workspaceId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setWorkspaceId(e.target.value)}
              style={css(CTL + "cursor:pointer;")}
              required
              disabled={wsQ.isLoading || wsQ.isError}
            >
              <option value="">{wsQ.isLoading ? "Loading workspaces…" : "Select a workspace"}</option>
              {workspaces.map((w) => (
                <option key={w.value} value={w.value}>{w.label}</option>
              ))}
            </select>
          </label>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(LABEL)}>Number of results</span>
            <input
              type="number"
              min={1}
              max={20}
              value={k}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setK(e.target.value)}
              style={css(CTL)}
              required
            />
          </label>
        </div>
        <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
          <span style={css(LABEL)}>Question</span>
          <input
            type="text"
            value={query}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
            placeholder="For example: how do I fuzz a WASM parser for out-of-bounds reads?"
            style={css(CTL)}
            required
          />
        </label>
        <div style={css(FORM_GRID)}>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(LABEL)}>Target kind (optional)</span>
            <input
              type="text"
              value={targetKind}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setTargetKind(e.target.value)}
              style={css(CTL)}
            />
          </label>
          <label style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
            <span style={css(LABEL)}>Primary language (optional)</span>
            <input
              type="text"
              value={primaryLanguage}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setPrimaryLanguage(e.target.value)}
              style={css(CTL)}
            />
          </label>
        </div>
        <div style={css("display:flex;justify-content:flex-end;")}>
          <button
            className="ui-button"
            type="submit"
            disabled={!canRun}
            style={css("background:var(--accent);border-color:var(--accent);color:var(--text-on-accent);")}
          >
            {running ? "Running preview…" : "Preview applicable patterns"}
          </button>
        </div>
      </form>

      <div style={css("display:flex;flex-direction:column;gap:var(--space-3);padding-top:var(--space-4);")}>
        {running && results === null ? <QueryState loading /> : null}
        {error ? <QueryState error={error} onRetry={() => { void runPreview(); }} /> : null}
        {error && results !== null && results.length > 0 ? (
          <p style={css("margin:0;font-size:var(--text-body);color:var(--text-muted);")}>Showing the previous results while the preview recovers.</p>
        ) : null}
        {!running && !error && results === null ? (
          <QueryState
            empty
            emptyTitle="Preview pattern retrieval"
            emptyText="Choose a workspace and enter a question, then run the preview."
          />
        ) : null}
        {!running && !error && results !== null && results.length === 0 ? (
          <QueryState
            empty
            emptyTitle="No applicable patterns"
            emptyText="Try a broader question or different optional target details."
          />
        ) : null}
        {results !== null && results.length > 0 ? (
          <>
            <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>{results.length} ranked patterns</h3>
            {results.map((r, i) => {
              const p = r.pattern;
              const id = String(p["id"] ?? i);
              const summary = String(p["summary"] ?? p["title"] ?? "Untitled pattern");
              return (
                <Panel
                  key={id}
                  title={summary}
                  eyebrow={<code style={css("font-family:var(--font-mono);font-size:var(--text-body);overflow-wrap:anywhere;")}>{id}</code>}
                  status={<span style={css("font-size:var(--text-body);font-variant-numeric:tabular-nums;color:var(--text-primary);")}>Relevance score: {r.score.toFixed(3)}</span>}
                >
                  <div style={css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;")}>
                    <span>Kind <StatusBadge value={String(p["kind"] ?? "Unknown").replace(/_/g, " ")} tone="muted" /></span>
                    <span>Status <StatusBadge value={String(p["status"] ?? "Unknown")} tone={String(p["status"] ?? "") === "active" ? "ok" : "muted"} /></span>
                    <span>Scope <StatusBadge value={String(p["scope"] ?? "Unknown")} tone="muted" /></span>
                  </div>
                  {r.matched_by.length > 0 ? (
                    <p style={css("margin:var(--space-2) 0 0;font-size:var(--text-body);color:var(--text-muted);overflow-wrap:anywhere;")}>
                      Matched by: {r.matched_by.join(", ")}
                    </p>
                  ) : null}
                </Panel>
              );
            })}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Bespoke wrapper for the VR patterns page: the declarative DataPage (list +
 * detail + edit + delete + promote/archive actions + kind/status/scope
 * filters) plus a "preview applicable" toolbar control that opens the
 * retrieval-simulation overlay. */
export default function VrPatternsPage(p: WindowChromeProps & PageOpenerProps): JSX.Element {
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <>
      <DataPage
        config={PAGE_CONFIGS["vr:patterns"]}
        configKey="vr:patterns"
        {...p}
        toolbarExtra={
          <button
            className="ui-button"
            type="button"
            onClick={() => setPreviewOpen(true)}
          >
            Preview applicable
          </button>
        }
      />
      {previewOpen ? <ApplicablePreview onClose={() => setPreviewOpen(false)} /> : null}
    </>
  );
}
