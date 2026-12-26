/** WidgetLayoutPage -- bespoke admin editor for the widget layout (req 32).
 *
 * Rows list every kind (parseLayout backfills missing kinds hidden), with a
 * hide/show checkbox and up/down reorder buttons. Reset restores the default
 * layout in the local draft; save persists via `useSaveWidgetLayout` which
 * calls PUT /widgets/layout and primes the query cache so the host reflects
 * the change immediately. Loading, saving, and error states are all live. */

import { useEffect, useMemo, useState, type JSX } from "react";

import type { WindowChromeProps } from "../contract";
import { Dialog, Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";
import { WIDGET_CATALOG } from "../widgets/catalog";
import { DEFAULT_LAYOUT, useSaveWidgetLayout, useWidgetLayout } from "../widgets/useWidgetLayout";
import type { WidgetLayout, WidgetLayoutEntry } from "../widgets/types";
import "../widgets/widgets.css";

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
  const [seeded, setSeeded] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  useEffect(() => {
    if (seeded || !query.data) return;
    setDraft({ version: 1, widgets: query.data.widgets.map((widget) => ({ ...widget })) });
    setSeeded(true);
  }, [query.data, seeded]);

  const rows = useMemo(() => draft?.widgets ?? [], [draft]);

  const toggleHidden = (id: string): void => {
    if (!draft) return;
    setDraft({
      version: 1,
      widgets: draft.widgets.map((widget) => (widget.id === id ? { ...widget, hidden: !widget.hidden } : widget)),
    });
    setSavedAt(null);
  };

  const move = (index: number, delta: number): void => {
    if (!draft) return;
    const next = draft.widgets.slice();
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    setDraft({ version: 1, widgets: reindex(next) });
    setSavedAt(null);
  };

  const confirmReset = (): void => {
    setDraft(cloneDefault());
    setSavedAt(null);
    setResetOpen(false);
  };

  const onSave = (): void => {
    if (!draft) return;
    save.mutate(reindexLayout(draft), {
      onSuccess: () => setSavedAt(Date.now()),
    });
  };

  const dirty = useMemo(() => {
    if (!draft || !query.data) return false;
    return JSON.stringify(draft) !== JSON.stringify(query.data);
  }, [draft, query.data]);

  let status = "Layout matches the saved configuration.";
  if (dirty) status = "Unsaved changes. Select Save layout to apply this draft.";
  if (save.isPending) status = "Saving widget layout…";
  if (savedAt && !dirty && !save.isPending) status = `Saved at ${new Date(savedAt).toLocaleTimeString()}.`;
  if (save.isError) status = "The layout was not saved. Your draft is unchanged; select Retry save to try again.";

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
      <div className="widget-layout">
        <header className="widget-layout__header">
          <div>
            <p className="widget-layout__eyebrow">Admin</p>
            <h1 data-page-heading>Widget layout</h1>
          </div>
          <p className="widget-layout__meta">Chat widget visibility and order</p>
        </header>
        <div className="widget-layout__scroll">
          <p className="widget-layout__intro">
            Choose which widgets are visible and change their order with the Move up and Move down buttons.
            Narrow console widths show the same widgets in a scrollable list instead of removing side widgets.
            Changes remain a draft until you save them.
          </p>
          <QueryState
            loading={query.isLoading && !draft}
            error={query.isError && !draft ? "Could not load the saved widget layout. Retry to fetch it again." : null}
            empty={!!draft && rows.length === 0}
            emptyTitle="No widgets in this layout"
            emptyText="Reset the draft to restore the seven catalogued widgets."
            onRetry={() => void query.refetch()}
          >
            {draft && rows.length > 0 ? (
              <Panel title="Widget order" status={`${rows.length} widgets`} className="widget-layout__panel">
                <ol className="widget-layout__list">
                  {rows.map((entry, index) => {
                    const catalog = WIDGET_CATALOG[entry.kind];
                    const widgetTitle = catalog?.title ?? entry.kind;
                    const upDisabled = index === 0 || save.isPending;
                    const downDisabled = index === rows.length - 1 || save.isPending;
                    return (
                      <li key={entry.id} className="widget-layout__row">
                        <div className="widget-layout__identity">
                          <p className="widget-layout__name">{widgetTitle}</p>
                          <p className="widget-layout__meta">
                            {entry.kind} · {entry.side} dock · Position {index + 1} of {rows.length}
                          </p>
                        </div>
                        <label className="widget-layout__visibility">
                          <input
                            type="checkbox"
                            checked={!entry.hidden}
                            disabled={save.isPending}
                            onChange={() => toggleHidden(entry.id)}
                            aria-label={`Show ${widgetTitle}`}
                          />
                          <span>Visible</span>
                        </label>
                        <div className="widget-layout__reorder" role="group" aria-label={`Reorder ${widgetTitle}`}>
                          <button
                            type="button"
                            className="widget-button"
                            onClick={() => move(index, -1)}
                            disabled={upDisabled}
                            aria-label={`Move ${widgetTitle} up`}
                          >
                            Move up
                          </button>
                          <button
                            type="button"
                            className="widget-button"
                            onClick={() => move(index, 1)}
                            disabled={downDisabled}
                            aria-label={`Move ${widgetTitle} down`}
                          >
                            Move down
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </Panel>
            ) : null}
          </QueryState>
          {draft ? (
            <div className="widget-layout__actions">
              <button
                type="button"
                className="widget-button widget-layout__save"
                onClick={onSave}
                disabled={save.isPending || !dirty}
              >
                {save.isPending ? "Saving…" : save.isError ? "Retry save" : "Save layout"}
              </button>
              <button
                type="button"
                className="widget-button"
                onClick={() => setResetOpen(true)}
                disabled={save.isPending}
              >
                Reset to defaults
              </button>
              <p
                className={`widget-layout__status${save.isError ? " widget-layout__status--error" : ""}`}
                role={save.isError ? "alert" : "status"}
              >
                {status}
              </p>
            </div>
          ) : null}
        </div>
        {resetOpen ? (
          <Dialog
            title="Reset widget layout draft?"
            onClose={() => setResetOpen(false)}
            footer={(
              <>
                <button type="button" className="widget-button" data-dialog-initial-focus onClick={() => setResetOpen(false)}>
                  Keep current draft
                </button>
                <button type="button" className="widget-button" onClick={confirmReset}>
                  Reset draft to defaults
                </button>
              </>
            )}
          >
            <p className="widget-layout__confirmation">
              This replaces the current draft with the default visibility and order for all seven widgets.
              It does not change the console until you select Save layout.
            </p>
          </Dialog>
        ) : null}
      </div>
    </ConsoleWindow>
  );
}

function reindexLayout(layout: WidgetLayout): WidgetLayout {
  return { version: 1, widgets: reindex(layout.widgets) };
}
