/**
 * In-window drill-down for the VR workspaces page: selecting a workspace row
 * lists the targets scoped to that workspace (server-side `?workspace_id=`
 * filter), and expanding a target reveals its investigations (reusing
 * TargetInvestigations), each of which raises the module's X-Ray. The whole
 * Workspace -> Target -> Investigation drill happens inside the detail panel,
 * so the operator never hops out through the top-level targets list
 * (req 4 / vr-navigation-ia AC3).
 */
import { useId, useState } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import { css } from "../css";
import { QueryState } from "../ui";
import { StatusBadge } from "./badges";
import TargetInvestigations from "./TargetInvestigations";

interface WorkspaceTarget {
  id: string;
  display_name?: string | null;
  kind?: string | null;
  status?: string | null;
  analysis_state?: string | null;
}

export interface WorkspaceTargetsProps {
  workspaceId: string;
  /** Targets list endpoint carrying the `workspace_id` filter (e.g. "/vr/targets"). */
  targetsEndpoint: string;
  /** Investigations list endpoint carrying the `target_id` filter (e.g. "/vr/investigations"). */
  investigationsEndpoint: string;
  /** Opens the X-Ray for one investigation. Caller wires the module key. */
  onOpenXray: (inv: Investigation) => void;
}

const rootStyle = css("grid-column:1/-1;display:flex;flex-direction:column;gap:var(--space-2);min-width:0;font-family:var(--font-sans);font-size:var(--text-body);");
const listStyle = css("display:flex;flex-direction:column;gap:var(--space-2);margin:0;padding:0;list-style:none;");
const metaStyle = css("font-size:var(--text-meta);color:var(--text-muted);");

function targetRowCss(active: boolean) {
  return css(
    `display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);width:100%;min-height:40px;padding:var(--space-2) var(--space-3);border:1px solid ${active ? "var(--accent)" : "var(--border-faint)"};border-radius:var(--radius-sm);background:${active ? "var(--surface-hover)" : "var(--surface-sunk)"};color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);text-align:left;cursor:pointer;`,
  );
}

export default function WorkspaceTargets({ workspaceId, targetsEndpoint, investigationsEndpoint, onOpenXray }: WorkspaceTargetsProps): JSX.Element {
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const idPrefix = useId();
  const q = useQuery({
    queryKey: ["workspace-targets", targetsEndpoint, workspaceId],
    queryFn: () => apiFetch<WorkspaceTarget[]>(`${targetsEndpoint}?workspace_id=${encodeURIComponent(workspaceId)}&limit=100`),
    enabled: Boolean(workspaceId),
    retry: false,
    refetchInterval: 15000,
  });
  const targets = q.data ?? [];

  return (
    <section style={rootStyle} aria-label="Workspace targets">
      <div style={css("display:flex;align-items:baseline;gap:var(--space-2);")}>
        <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>Targets</h3>
        {q.isSuccess ? <span style={metaStyle}>{targets.length} total</span> : null}
      </div>
      {q.isLoading && !q.data ? <QueryState loading /> : null}
      {q.isError ? <QueryState error={q.error} onRetry={() => { void q.refetch(); }} /> : null}
      {q.isError && targets.length > 0 ? <p style={{ ...metaStyle, margin: 0, fontSize: "var(--text-body)", color: "var(--text-primary)" }}>Showing the last loaded targets.</p> : null}
      {!q.isLoading && !q.isError && targets.length === 0 ? (
        <QueryState empty emptyTitle="No targets yet" emptyText="This workspace does not contain any targets." />
      ) : null}
      {targets.length > 0 ? (
        <ul style={listStyle}>
          {targets.map((t) => {
            const active = openTarget === t.id;
            const label = t.display_name || t.id;
            const regionId = `${idPrefix}-target-${t.id}`;
            return (
              <li key={t.id} style={css("display:flex;flex-direction:column;gap:var(--space-2);min-width:0;")}>
                <button
                  type="button"
                  aria-expanded={active}
                  aria-controls={active ? regionId : undefined}
                  aria-label={`${active ? "Hide" : "Show"} investigations for ${label}`}
                  onClick={() => setOpenTarget((cur) => (cur === t.id ? null : t.id))}
                  style={targetRowCss(active)}
                >
                  <span style={css("flex:1 1 220px;min-width:0;overflow-wrap:anywhere;")}>{label}</span>
                  <span style={metaStyle}>Kind: {t.kind ?? "Not specified"}</span>
                  {t.status ? <span style={metaStyle}>Target status:</span> : null}
                  {t.status ? <StatusBadge value={t.status} /> : null}
                  {t.analysis_state ? <span style={metaStyle}>Analysis:</span> : null}
                  {t.analysis_state ? <StatusBadge value={t.analysis_state} /> : null}
                  <span aria-hidden="true">{active ? "Hide ▲" : "Show ▼"}</span>
                </button>
                {active ? (
                  <div
                    id={regionId}
                    role="region"
                    aria-label={`Investigations for ${label}`}
                    style={css("min-width:0;padding:var(--space-2);border-left:2px solid var(--border-soft);")}
                  >
                    <TargetInvestigations targetId={t.id} endpoint={investigationsEndpoint} onOpenXray={onOpenXray} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
