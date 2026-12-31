/** Persistent cross-page selection, per-record outcomes, and failed-only retry. */

import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";

import type { PageAction } from "./types";

export interface BulkRowResult {
  id: string;
  label: string;
  outcome: "succeeded" | "failed" | "ineligible" | "skipped";
  reason?: string;
}

export interface BulkBarProps {
  selectedCount: number;
  currentPageSelectedCount: number;
  bulkActions: PageAction[];
  actionPending: boolean;
  onBulk: (a: PageAction) => void;
  onClear: () => void;
  results: string | null;
  outcomes: BulkRowResult[];
  onRetryFailed: () => void;
}

export function BulkBar(props: BulkBarProps): JSX.Element | null {
  const {
    selectedCount, currentPageSelectedCount, bulkActions, actionPending,
    onBulk, onClear, results, outcomes, onRetryFailed,
  } = props;
  const failedCount = outcomes.filter((result) => result.outcome === "failed").length;
  if (bulkActions.length === 0 || (selectedCount === 0 && !results)) return null;
  return (
    <div className="bulk-bar flex flex-wrap items-center gap-2">
      <Badge variant="secondary">{selectedCount} selected across pages</Badge>
      <span className="text-sm text-muted-foreground">{currentPageSelectedCount} on this page</span>
      <ButtonGroup className="max-w-full flex-wrap" aria-label="Bulk actions">
        {bulkActions.map((action) => (
          <Button
            key={action.label}
            type="button"
            variant={action.destructive ? "destructive" : "outline"}
            size="sm"
            onClick={() => onBulk(action)}
            disabled={actionPending || selectedCount === 0}
          >
            {action.label}
          </Button>
        ))}
        <Button type="button" variant="ghost" size="sm" onClick={onClear} disabled={actionPending}>clear</Button>
      </ButtonGroup>
      {failedCount > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetryFailed} disabled={actionPending}>
          Retry failed only ({failedCount})
        </Button>
      ) : null}
      {results ? <span className="text-sm text-muted-foreground" role="status" aria-live="polite">{results}</span> : null}
      {outcomes.length > 0 ? (
        <details className="w-full">
          <summary className="cursor-pointer text-sm">Per-record results ({outcomes.length})</summary>
          <ul className="m-0 mt-2 flex max-h-64 flex-col gap-1 overflow-auto pl-5" aria-label="Bulk action results by record">
            {outcomes.map((result) => (
              <li key={`${result.id}-${result.outcome}`} className="text-sm">
                <span className="font-medium">{result.label}</span>
                {` — ${result.outcome}`}
                {result.reason ? <span className={result.outcome === "failed" ? "text-destructive" : "text-muted-foreground"}>: {result.reason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
