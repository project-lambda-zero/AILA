/** The DataPage bulk-selection bar: shown for selected rows or the latest
 * result on a config with bulkActions. DataPage submits once per eligible,
 * loaded row and reports every other selected ID as skipped. */

import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";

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
    <div className="bulk-bar flex flex-wrap items-center gap-2">
      <Badge variant="secondary">{selectedCount} selected</Badge>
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
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClear}
          disabled={actionPending}
        >
          clear
        </Button>
      </ButtonGroup>
      {results ? <span className="text-sm text-muted-foreground" role="status" aria-live="polite">{results}</span> : null}
    </div>
  );
}
