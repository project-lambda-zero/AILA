/** WidgetLayoutPage -- bespoke admin editor for the widget layout (req 32).
 *
 * Rows list every kind (parseLayout backfills missing kinds hidden), with a
 * hide/show checkbox and up/down reorder buttons. Reset restores the default
 * layout in the local draft; save persists via `useSaveWidgetLayout` which
 * calls PUT /widgets/layout and primes the query cache so the host reflects
 * the change immediately. Loading, saving, and error states are all live. */

import { useEffect, useMemo, useState, type JSX } from "react";
import { ArrowDown, ArrowUp, LayoutGrid } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { WIDGET_CATALOG } from "../widgets/catalog";
import { DEFAULT_LAYOUT, useSaveWidgetLayout, useWidgetLayout } from "../widgets/useWidgetLayout";
import type { WidgetLayout, WidgetLayoutEntry } from "../widgets/types";

function cloneDefault(): WidgetLayout {
  return { version: 1, widgets: DEFAULT_LAYOUT.widgets.map((w) => ({ ...w })) };
}

function reindex(widgets: WidgetLayoutEntry[]): WidgetLayoutEntry[] {
  return widgets.map((w, i) => ({ ...w, order: i }));
}

export default function WidgetLayoutPage(p: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = p;
  const query = useWidgetLayout();
  const save = useSaveWidgetLayout();

  const [draft, setDraft] = useState<WidgetLayout | null>(null);
  const [cleanLayout, setCleanLayout] = useState<WidgetLayout | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  useEffect(() => {
    if (seeded || !query.data) return;
    const loaded: WidgetLayout = { version: 1, widgets: query.data.widgets.map((w) => ({ ...w })) };
    setDraft(loaded);
    setCleanLayout(loaded);
    setSeeded(true);
  }, [query.data, seeded]);

  const rows = useMemo(() => draft?.widgets ?? [], [draft]);

  const toggleHidden = (id: string) => {
    if (!draft) return;
    setSavedAt(null);
    setDraft({
      version: 1,
      widgets: draft.widgets.map((w) => (w.id === id ? { ...w, hidden: !w.hidden } : w)),
    });
  };

  const move = (index: number, delta: number) => {
    if (!draft || save.isPending) return;
    const next = draft.widgets.slice();
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    setSavedAt(null);
    setDraft({ version: 1, widgets: reindex(next) });
  };

  const onReset = () => {
    setDraft(cloneDefault());
    setSavedAt(null);
  };

  const onSave = () => {
    if (!draft || !dirty || save.isPending) return;
    const layout = reindexLayout(draft);
    save.mutate(layout, {
      onSuccess: () => {
        setDraft(layout);
        setCleanLayout(layout);
        setSavedAt(Date.now());
      },
    });
  };

  const dirty = useMemo(() => {
    if (!draft || !cleanLayout) return false;
    return JSON.stringify(draft) !== JSON.stringify(cleanLayout);
  }, [draft, cleanLayout]);

  const body = (() => {
    if (query.isLoading && !draft) {
      return (
        <div className="flex flex-1 flex-col gap-3 p-4" role="status">
          <span className="sr-only">loading layout…</span>
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} className="h-12 max-w-[720px] w-full" />
          ))}
        </div>
      );
    }
    if (query.isError && !draft) {
      return (
        <div className="flex flex-1 items-center justify-center p-4">
          <Alert variant="destructive" className="max-w-sm">
            <AlertTitle>failed to load widget layout</AlertTitle>
            <AlertDescription>The saved widget visibility and order could not be read.</AlertDescription>
          </Alert>
        </div>
      );
    }
    if (!draft) return <div className="flex-1" aria-hidden="true" />;
    return (
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <Card className="max-w-[720px] gap-0 rounded-md py-0">
          {rows.map((entry, i) => {
            const cat = WIDGET_CATALOG[entry.kind];
            const widgetTitle = cat?.title ?? entry.kind;
            const upDisabled = save.isPending || i === 0;
            const downDisabled = save.isPending || i === rows.length - 1;
            return (
              <div
                key={entry.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-border px-3 py-2 font-mono text-[13px] last:border-b-0"
              >
                <Checkbox
                  checked={!entry.hidden}
                  onCheckedChange={() => toggleHidden(entry.id)}
                  disabled={save.isPending}
                  aria-label={`show ${widgetTitle}`}
                />
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[13px] text-foreground">{widgetTitle}</span>
                  <span className="text-xs uppercase tracking-[0.1em] text-muted-foreground">
                    {entry.kind} · {entry.side}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  onClick={() => move(i, -1)}
                  disabled={upDisabled}
                  title={`move ${widgetTitle} up`}
                  aria-label={`move ${widgetTitle} up`}
                >
                  <ArrowUp />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  onClick={() => move(i, 1)}
                  disabled={downDisabled}
                  title={`move ${widgetTitle} down`}
                  aria-label={`move ${widgetTitle} down`}
                >
                  <ArrowDown />
                </Button>
              </div>
            );
          })}
        </Card>
        <div className="mt-4 flex max-w-[720px] flex-wrap items-center gap-3">
          <ButtonGroup aria-label="Widget layout actions">
            <Button
              type="button"
              className="font-mono uppercase"
              onClick={onSave}
              disabled={!query.data || save.isPending || !dirty}
            >
              {save.isPending ? "saving…" : "save"}
            </Button>
            <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
              <AlertDialogTrigger
                render={<Button type="button" variant="outline" className="font-mono uppercase" disabled={save.isPending}>reset to default</Button>}
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reset widget layout?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This replaces the current draft with the default widget layout. Save to apply it to your widgets.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>keep current layout</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => {
                      onReset();
                      setResetOpen(false);
                    }}
                  >
                    reset to default
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </ButtonGroup>
          {savedAt && !dirty && !save.isPending && !save.isError ? (
            <Badge variant="secondary" className="font-mono font-normal uppercase text-chart-3">saved</Badge>
          ) : null}
          {dirty && !save.isPending && !save.isError ? (
            <Badge variant="outline" className="font-mono font-normal uppercase">unsaved changes</Badge>
          ) : null}
        </div>
        {save.isError ? (
          <Alert variant="destructive" className="mt-3 max-w-[720px]">
            <AlertTitle>save failed</AlertTitle>
            <AlertDescription>The widget layout was not persisted.</AlertDescription>
          </Alert>
        ) : null}
      </div>
    );
  })();

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFocused={isFocused}
      isFullscreen={isFullscreen}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      <div className="absolute inset-0 flex flex-col overflow-hidden bg-background font-mono text-foreground">
        <header className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-4 py-2 text-[13px] uppercase tracking-[0.12em] text-muted-foreground">
          <LayoutGrid className="size-4 text-primary" aria-hidden="true" />
          <span className="font-bold tracking-[0.16em] text-foreground">admin · widget layout</span>
          <span className="normal-case tracking-[0.04em]">chat-panel floaters — visibility and order</span>
        </header>
        {body}
      </div>
    </ConsoleWindow>
  );
}

function reindexLayout(layout: WidgetLayout): WidgetLayout {
  return { version: 1, widgets: reindex(layout.widgets) };
}
