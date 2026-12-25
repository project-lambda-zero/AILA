/** Step 1 for the automation wizard: the live action registry catalog,
 * grouped by owning module. */

import { useMemo } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import type { AutomationActionInfo } from "../../../api/automation";

export function ActionCatalog({
  actions,
  loading,
  error,
  selectedId,
  onPick,
  onRetry,
}: {
  actions: AutomationActionInfo[];
  loading: boolean;
  error: string | null;
  selectedId: string;
  onPick: (id: string) => void;
  onRetry: () => unknown;
}): JSX.Element {
  const grouped = useMemo(() => {
    const buckets: Record<string, AutomationActionInfo[]> = {};
    for (const a of actions) {
      const key = a.module_id || "platform";
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(a);
    }
    return Object.entries(buckets).sort(([a], [b]) => a.localeCompare(b));
  }, [actions]);

  if (loading) {
    return <span className="inline-flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-hidden="true" />loading action catalog…</span>;
  }
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Unable to load automation action catalog</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={() => void onRetry()}>Retry action catalog</Button>
        </div>
      </Alert>
    );
  }
  if (actions.length === 0) {
    return <Empty><EmptyHeader><EmptyTitle>no actions registered -- nothing to schedule</EmptyTitle></EmptyHeader></Empty>;
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted-foreground">
        an action is a platform-registered operation a module exposes for scheduling. the catalog below reflects the live AutomationRegistry; pick one to bind it to a target and a cron.
      </p>
      {grouped.map(([module, rows]) => (
        <section key={module} className="flex flex-col gap-2">
          <h3 className="text-xs uppercase tracking-[0.16em] text-muted-foreground">module · {module}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2">
            {rows.map((action) => {
              const active = action.action_id === selectedId;
              return (
                <Button
                  key={action.action_id}
                  type="button"
                  variant="outline"
                  aria-pressed={active}
                  onClick={() => onPick(action.action_id)}
                  className={`flex h-auto flex-col items-start gap-2 whitespace-normal p-3 text-left font-mono ${active ? "border-primary bg-primary/10" : ""}`}
                >
                  <span className="text-[13px] tracking-[0.04em] text-foreground">{action.action_id}</span>
                  <span className="text-[13px] leading-normal text-muted-foreground">{action.description}</span>
                </Button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
