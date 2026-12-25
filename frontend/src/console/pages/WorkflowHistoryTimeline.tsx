import { useState } from "react";
import type { JSX } from "react";

import { Button } from "@/components/ui/button";

/** Display-neutral transition history shared by workflow runs, tasks, and
 * findings. Hosts retain their own API contract and map it to this shape. */
export interface WorkflowHistoryEntry {
  key: string;
  sequence: number;
  fromState: string | null;
  toState: string;
  happenedAt: string;
  event?: string | null;
  durationMs?: number | null;
  errorClass?: string | null;
  errorMessage?: string | null;
  transitionedBy?: string | null;
  notes?: string | null;
}

interface Segment {
  key: string;
  items: WorkflowHistoryEntry[];
}

/** Collapse only consecutive retries into the same state, preserving order. */
function collapse(rows: WorkflowHistoryEntry[]): Segment[] {
  const segments: Segment[] = [];
  for (const row of rows) {
    const last = segments[segments.length - 1];
    if (last && last.items[last.items.length - 1].toState === row.toState) {
      last.items.push(row);
    } else {
      segments.push({ key: row.key, items: [row] });
    }
  }
  return segments;
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function EntryContent({ entry }: { entry: WorkflowHistoryEntry }): JSX.Element {
  const hasMetadata = entry.event || entry.durationMs != null || entry.errorClass || entry.transitionedBy;
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-baseline gap-2">
        <span className="shrink-0 font-mono text-xs text-muted-foreground">#{entry.sequence}</span>
        <span className="min-w-0 break-words font-mono text-sm text-foreground">{entry.fromState ?? "∅"} → {entry.toState}</span>
        <span className="flex-1" />
        <time dateTime={entry.happenedAt} className="shrink-0 font-mono text-xs text-muted-foreground">{entry.happenedAt}</time>
      </span>
      {hasMetadata ? (
        <span className="flex flex-wrap items-center gap-2 text-sm">
          {entry.event ? <><span className="text-muted-foreground">event</span><span className="font-mono text-muted-foreground">{entry.event}</span></> : null}
          {entry.durationMs != null ? <><span className="text-muted-foreground">took</span><span className="font-mono text-muted-foreground">{fmtDuration(entry.durationMs)}</span></> : null}
          {entry.transitionedBy ? <><span className="text-muted-foreground">changed by</span><span className="font-mono text-muted-foreground">{entry.transitionedBy}</span></> : null}
          {entry.errorClass ? <span className="font-mono text-[var(--status-warn-text)]">{entry.errorClass}</span> : null}
        </span>
      ) : null}
      {entry.errorMessage ? (
        <span className="whitespace-pre-wrap break-words rounded-sm bg-[color-mix(in_srgb,var(--status-warn)_8%,transparent)] px-2 py-1 font-mono text-sm text-[var(--status-warn-text)]">{entry.errorMessage}</span>
      ) : null}
      {entry.notes ? <span className="whitespace-pre-wrap break-words rounded-sm bg-muted/50 px-2 py-1 text-sm text-muted-foreground">{entry.notes}</span> : null}
    </>
  );
}

const entryClasses = "h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1 whitespace-normal rounded-md px-2 py-2 text-left";

function EntryCard({ entry, selected, onSelect }: { entry: WorkflowHistoryEntry; selected: boolean; onSelect?: (entry: WorkflowHistoryEntry) => void }): JSX.Element {
  if (!onSelect) {
    return <div className={`flex border border-border bg-transparent ${entryClasses}`}><EntryContent entry={entry} /></div>;
  }
  return (
    <Button
      type="button"
      variant={selected ? "secondary" : "outline"}
      aria-pressed={selected}
      onClick={() => onSelect(entry)}
      className={entryClasses}
    >
      <EntryContent entry={entry} />
    </Button>
  );
}

function SegmentRow({ segment, selectedKey, onSelect }: { segment: Segment; selectedKey: string | null; onSelect?: (entry: WorkflowHistoryEntry) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  if (segment.items.length === 1) {
    const entry = segment.items[0];
    return <EntryCard entry={entry} selected={entry.key === selectedKey} onSelect={onSelect} />;
  }
  const first = segment.items[0];
  const last = segment.items[segment.items.length - 1];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="h-auto w-full min-w-0 justify-start gap-2 whitespace-normal border-dashed px-2 py-2 text-left"
      >
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          <span aria-hidden="true">{open ? "▾" : "▸"} </span>#{first.sequence}–{last.sequence}
        </span>
        <span className="min-w-0 break-words font-mono text-sm text-foreground">{first.fromState ?? "∅"} → {first.toState}</span>
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-sm text-primary">×{segment.items.length}</span>
      </Button>
      {open ? (
        <div className="ml-1 flex flex-col gap-1 border-l border-border pl-3">
          {segment.items.map((entry) => <EntryCard key={entry.key} entry={entry} selected={entry.key === selectedKey} onSelect={onSelect} />)}
        </div>
      ) : null}
    </div>
  );
}

/** Ordered cards with the same retry grouping and metadata treatment as the
 * admin workflow timeline. `entries` stays in the API's chronological order. */
export function WorkflowHistoryTimeline({ entries, selectedKey = null, onSelect }: { entries: WorkflowHistoryEntry[]; selectedKey?: string | null; onSelect?: (entry: WorkflowHistoryEntry) => void }): JSX.Element {
  return (
    <ol aria-label="Workflow transition history" className="m-0 flex list-none flex-col gap-1 p-0">
      {collapse(entries).map((segment) => (
        <li key={segment.key} className="min-w-0">
          <SegmentRow segment={segment} selectedKey={selectedKey} onSelect={onSelect} />
        </li>
      ))}
    </ol>
  );
}
