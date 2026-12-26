/** The DataPage bulk-selection bar: shown when rows are selected on a config
 * with bulkActions; fires each action once per selected row. */

import type { JSX } from "react";

import { css } from "../../css";
import { actionBtn } from "./styles";
import type { PageAction } from "./types";

export interface BulkBarProps {
  selectedCount: number;
  bulkActions: PageAction[];
  actionPending: boolean;
  onBulk: (a: PageAction) => void;
  onClear: () => void;
  results: string | null;
}

export function BulkBar(props: BulkBarProps): JSX.Element | null {
  const { selectedCount, bulkActions, actionPending, onBulk, onClear, results } = props;
  if (bulkActions.length === 0) return null;
  if (selectedCount === 0) {
    return results ? (
      <div style={css("padding:8px 12px;border-bottom:1px solid var(--border-soft);font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")} role="status">
        {results}
      </div>
    ) : null;
  }
  return (
    <div style={css("display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--border-soft);background:color-mix(in srgb,var(--accent) 6%,transparent);flex-wrap:wrap;font-family:var(--font-sans);font-size:var(--text-body,14px);")}>
      <span style={css("color:var(--accent);")}>{selectedCount} selected</span>
      {bulkActions.map((a) => (
        <button
          key={a.label}
          type="button"
          onClick={() => onBulk(a)}
          disabled={actionPending}
          style={actionBtn(a, "4px 10px")}
        >
          {a.label}
        </button>
      ))}
      <button
        type="button"
        onClick={onClear}
        style={css("min-height:32px;padding:4px 10px;border:1px solid var(--border-soft);border-radius:2px;background:transparent;color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;")}
      >
        Clear selection
      </button>
      {results ? <span role="status" style={css("font-size:var(--text-body,14px);color:var(--text-muted);")}>{results}</span> : null}
    </div>
  );
}
