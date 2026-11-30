import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { ChangeEvent, FormEvent, JSX, RefObject } from "react";

import { apiFetch } from "../../api/client";
import { fetchFieldOptions } from "../../api/mutations";
import type { FieldOption } from "../../api/mutations";
import { asRecord } from "../../api/parse";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { useDialogFocus } from "../useDialogFocus";
import { StatusBadge } from "./badges";
import { PAGE_CONFIGS } from "./configs";
import DataPage from "./DataPage";
import "./VrPatternsPage.css";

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
function ApplicablePreview({
  onClose,
  invokerRef,
}: {
  onClose: () => void;
  invokerRef: RefObject<HTMLButtonElement | null>;
}): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: onClose,
    initialFocusRef: closeRef,
    invokerRef,
  });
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

  const run = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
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
      setError(err instanceof Error ? err.message : "request failed");
      setResults(null);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="vr-patterns-preview-scrim" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="applicable patterns preview"
        tabIndex={-1}
        className="vr-patterns-preview"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vr-patterns-preview__header">
          <span className="vr-patterns-preview__title">applicable patterns preview</span>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="close"
            className="vr-patterns-preview__close"
          >
            {"\u2715"}
          </button>
        </div>

        <form onSubmit={run} className="vr-patterns-preview__form">
          <p className="vr-patterns-preview__description">
            simulate the retrieval gate an agent hits: only active patterns in the workspace/team/global scope chain are ranked and returned.
          </p>
          <div className="vr-patterns-preview__fields">
            <label className="vr-patterns-preview__field">
              <span className="vr-patterns-preview__label">workspace *</span>
              <select
                value={workspaceId}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setWorkspaceId(e.target.value)}
                className="vr-patterns-preview__input vr-patterns-preview__select"
              >
                <option value="">{wsQ.isLoading ? "loading\u2026" : "select a workspace"}</option>
                {workspaces.map((w) => (
                  <option key={w.value} value={w.value}>{w.label}</option>
                ))}
              </select>
            </label>
            <label className="vr-patterns-preview__field">
              <span className="vr-patterns-preview__label">results (k)</span>
              <input
                type="number"
                min={1}
                max={20}
                value={k}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setK(e.target.value)}
                className="vr-patterns-preview__input"
              />
            </label>
          </div>
          <label className="vr-patterns-preview__field">
            <span className="vr-patterns-preview__label">question *</span>
            <input
              type="text"
              value={query}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
              placeholder="e.g. how do I fuzz a wasm parser for OOB reads"
              className="vr-patterns-preview__input"
            />
          </label>
          <div className="vr-patterns-preview__fields">
            <label className="vr-patterns-preview__field">
              <span className="vr-patterns-preview__label">target kind</span>
              <input
                type="text"
                value={targetKind}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setTargetKind(e.target.value)}
                placeholder="optional"
                className="vr-patterns-preview__input"
              />
            </label>
            <label className="vr-patterns-preview__field">
              <span className="vr-patterns-preview__label">primary language</span>
              <input
                type="text"
                value={primaryLanguage}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setPrimaryLanguage(e.target.value)}
                placeholder="optional"
                className="vr-patterns-preview__input"
              />
            </label>
          </div>
          <div className="vr-patterns-preview__actions">
            <button type="submit" disabled={!canRun} className="vr-patterns-preview__run">
              {running ? "running\u2026" : "preview"}
            </button>
          </div>
        </form>

        <div className="vr-patterns-preview__results">
          {error ? (
            <div className="vr-patterns-preview__error">failed: {error}</div>
          ) : null}
          {results === null ? (
            <div className="vr-patterns-preview__empty">
              choose a workspace and question, then run a preview.
            </div>
          ) : results.length === 0 ? (
            <div className="vr-patterns-preview__empty">
              no applicable patterns for this query.
            </div>
          ) : (
            <>
              <div className="vr-patterns-preview__result-count">
                {results.length} ranked
              </div>
              {results.map((r, i) => {
                const p = r.pattern;
                const id = String(p["id"] ?? i);
                return (
                  <div key={id} className="vr-patterns-preview__result">
                    <div className="vr-patterns-preview__result-heading">
                      <span className="vr-patterns-preview__summary">{String(p["summary"] ?? "\u2014")}</span>
                      <span className="vr-patterns-preview__score">{r.score.toFixed(3)}</span>
                    </div>
                    <div className="vr-patterns-preview__result-meta">
                      <StatusBadge value={String(p["kind"] ?? "\u2014").replace(/_/g, " ")} tone="muted" />
                      <StatusBadge value={String(p["status"] ?? "\u2014")} tone={String(p["status"] ?? "") === "active" ? "ok" : "muted"} />
                      <StatusBadge value={String(p["scope"] ?? "\u2014")} tone="muted" />
                      {r.matched_by.length > 0 ? (
                        <span className="vr-patterns-preview__matched-by">
                          matched by {r.matched_by.join(", ")}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Bespoke wrapper for the VR patterns page: the declarative DataPage (list +
 * detail + edit + delete + promote/archive actions + kind/status/scope
 * filters) plus a "preview applicable" toolbar control that opens the
 * retrieval-simulation overlay. */
export default function VrPatternsPage(p: WindowChromeProps & PageOpenerProps): JSX.Element {
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewInvokerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DataPage
        config={PAGE_CONFIGS["vr:patterns"]}
        configKey="vr:patterns"
        {...p}
        toolbarExtra={
          <button
            ref={previewInvokerRef}
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="vr-patterns-toolbar-preview"
          >
            preview applicable
          </button>
        }
      />
      {previewOpen ? <ApplicablePreview onClose={() => setPreviewOpen(false)} invokerRef={previewInvokerRef} /> : null}
    </>
  );
}
