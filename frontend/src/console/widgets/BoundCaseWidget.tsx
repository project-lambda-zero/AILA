/** BoundCaseWidget -- summary of the currently bound investigation.
 *
 * Reads live investigations from GET /investigations via `useInvestigations`
 * and finds the row whose id matches `props.boundId`. Renders the module,
 * short case id (`shortCaseId(moduleId, id)`), state (status || phase),
 * updated_at wall clock, and branch_count. No fabrication: when the bind
 * is null or the id is unknown the widget shows an honest empty state. */

import type { JSX } from "react";

import { useInvestigations } from "../../api/hooks";
import { shortCaseId } from "../ids";
import { QueryState } from "../ui";
import type { WidgetProps } from "./types";

function formatTime(iso: string | undefined | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export default function BoundCaseWidget(props: WidgetProps): JSX.Element {
  const { moduleId, boundId, onUnbind } = props;
  const q = useInvestigations();
  const hasData = q.data !== undefined;
  const inv = (q.data ?? []).find((row) => row.id === boundId);
  const state = inv?.status ?? inv?.phase ?? "Unknown";
  const lastUpdate = formatTime(inv?.updated_at);
  const branches = inv?.branch_count ?? 0;

  return (
    <div className="widget-body" role="region" aria-label="Bound case content" tabIndex={0}>
      <div className="widget-body__header">
        <p className="widget-body__heading">Current investigation</p>
        {onUnbind && boundId ? (
          <button type="button" className="widget-button" onClick={onUnbind}>
            Unbind
          </button>
        ) : null}
      </div>
      {q.isError && hasData ? (
        <div className="widget-body__notice" role="alert">
          <p>Refresh failed. Showing the last loaded investigation data.</p>
          <button type="button" className="widget-button" onClick={() => void q.refetch()}>Retry</button>
        </div>
      ) : null}
      <QueryState
        loading={q.isLoading && !hasData}
        error={q.isError && !hasData ? "Could not load investigations. Check the connection and try again." : null}
        empty={!boundId || !inv}
        emptyTitle={boundId ? "Investigation not found" : "No bound investigation"}
        emptyText={boundId
          ? "The bound investigation is not in the current list. Refresh the console or bind another investigation."
          : "Bind an investigation in the console to see its state and branch count."}
        onRetry={() => void q.refetch()}
      >
        {inv ? (
          <dl className="widget-body__rows">
            <div className="widget-body__row"><dt>Module</dt><dd>{moduleId}</dd></div>
            <div className="widget-body__row"><dt>Case ID</dt><dd className="technical-value">{shortCaseId(moduleId, inv.id)}</dd></div>
            <div className="widget-body__row"><dt>State</dt><dd>{state}</dd></div>
            <div className="widget-body__row"><dt>Last update</dt><dd>{lastUpdate || "Not available"}</dd></div>
            <div className="widget-body__row"><dt>Live branches</dt><dd>{branches}</dd></div>
          </dl>
        ) : null}
      </QueryState>
    </div>
  );
}
