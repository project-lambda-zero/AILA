/** The DataPage bulk-selection bar: shown for selected rows or the latest
 * result on a config with bulkActions. DataPage submits once per eligible,
 * loaded row and reports every other selected ID as skipped. */

import type { JSX } from "react";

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
  if (bulkActions.length === 0 || (selectedCount === 0 && !results)) return null;
  return (
    <div className="bulk-bar">
      <span>{selectedCount} selected</span>
      {bulkActions.map((a) => (
        <button
          key={a.label}
          type="button"
          className={a.destructive ? "button-danger" : "button-ghost"}
          onClick={() => onBulk(a)}
          disabled={actionPending || selectedCount === 0}
        >
          {a.label}
        </button>
      ))}
      <button
        type="button"
        className="button-ghost"
        onClick={onClear}
        disabled={actionPending}
      >
        clear
      </button>
      {results ? <span className="tone-muted" role="status" aria-live="polite">{results}</span> : null}
    </div>
  );
}
