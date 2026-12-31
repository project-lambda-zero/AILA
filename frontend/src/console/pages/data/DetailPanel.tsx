/** DataPage record detail: persistent identity, mobile focus management,
 * grouped actions and danger zone, action errors, field grid with detail
 * links, and the optional bespoke body or event timeline. */

import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { JSX, ReactNode, RefObject } from "react";

import { ArrowUpRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

import { StatusBadge } from "../badges";
import { EventTimeline } from "../EventTimeline";
import StructuredValue from "../StructuredValue";
import { structuredEntries, structuredFieldLabel } from "../../StructuredData";
import type { DataRow, PageAction, PageDetailConfig } from "./types";
import { inertOutside } from "../../useDialogFocus";

function existingText(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export interface DetailPanelProps {
  row: DataRow;
  detail: PageDetailConfig;
  /** Rendered instead of the generic field grid (bespoke drill-down body). */
  detailBody?: (row: DataRow) => ReactNode;
  rowActions: PageAction[];
  onAction: (a: PageAction, row: DataRow) => void;
  actionPending: boolean;
  canEdit: boolean;
  onEdit: () => void;
  canDelete: boolean;
  onDelete: (row: DataRow) => void;
  onOpenViewer: (row: DataRow) => void;
  onOpenPage?: (moduleKey: string, section: string, label: string, investigationId?: string | null) => void;
  onClose: () => void;
  /** Inline-size container that owns the split/detail layout. */
  containerRef: RefObject<HTMLElement | null>;
}

export function DetailPanel(props: DetailPanelProps): JSX.Element {
  const {
    row: sel, detail, detailBody, rowActions, onAction, actionPending,
    canEdit, onEdit, canDelete, onDelete, onOpenViewer, onOpenPage, onClose, containerRef,
  } = props;
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const dangerTitleId = useId();
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    if (!isMobile || !sheetRef.current) return;
    return inertOutside(sheetRef.current);
  }, [isMobile]);
  // DataPage passes its complete PageConfig here; the narrower public detail
  // contract deliberately does not require list-only fields from other callers.
  const idField = (detail as PageDetailConfig & { idField?: string }).idField ?? "id";
  const recordId = existingText(sel[idField]);
  let recordName: string | null = null;
  for (const field of ["display_name", "name", "title"]) {
    recordName = existingText(sel[field]);
    if (recordName) break;
  }

  useEffect(() => {
    closeRef.current?.focus();
  }, [recordId, recordName, isMobile]);

  useEffect(() => {
    const container = containerRef.current;
    if (container && typeof ResizeObserver === "function") {
      const update = (): void => setIsMobile(container.clientWidth <= 900);
      update();
      const observer = new ResizeObserver(update);
      observer.observe(container);
      return () => observer.disconnect();
    }
    // Non-layout test environments and older browsers retain a viewport
    // fallback; real containers use the observer above.
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 900px)");
    const update = (): void => setIsMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [containerRef]);

  const routineActions = rowActions.filter((a) => !a.destructive && (a.download || a.method === "GET"));
  const stateActions = rowActions.filter((a) => !a.destructive && !a.download && a.method !== "GET");
  const dangerActions = rowActions.filter((a) => a.destructive);
  const hasRoutineActions = Boolean(detail.rowViewer) || routineActions.length > 0;
  const hasStateActions = canEdit || stateActions.length > 0;
  const hasDangerActions = canDelete || dangerActions.length > 0;

  const renderAction = (action: PageAction, variant: "outline" | "destructive" = "outline"): JSX.Element => (
    <Button
      key={action.label}
      type="button"
      variant={variant}
      size="sm"
      onClick={() => onAction(action, sel)}
      disabled={actionPending}
    >
      {action.label}
    </Button>
  );

  const content = (mobile: boolean): JSX.Element => (
    <>
      <div className="data-panel-title">
        <div className="detail-identity">
          {mobile ? (
            <SheetTitle className="data-panel-heading">{recordName ?? recordId ?? "Record details"}</SheetTitle>
          ) : (
            <h2 id={titleId} className="data-panel-heading">{recordName ?? recordId ?? "Record details"}</h2>
          )}
          {mobile ? (
            <SheetDescription>ID {recordId ?? "Not recorded"}</SheetDescription>
          ) : (
            <span>ID {recordId ?? "Not recorded"}</span>
          )}
          {sel["status"] != null ? <StatusBadge value={sel["status"]} /> : null}
        </div>
        <Button
          ref={closeRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          title="Close detail (Escape)"
        >
          Back to list
        </Button>
      </div>

      {hasRoutineActions || hasStateActions ? (
        <div className="detail-actions">
          {hasRoutineActions ? (
            <ButtonGroup className="detail-action-group max-w-full flex-wrap" aria-label="Routine actions">
              <span className="px-2 text-sm text-muted-foreground">View</span>
              {detail.rowViewer ? (
                <Button type="button" variant="outline" size="sm" onClick={() => onOpenViewer(sel)}>
                  {detail.rowViewer.actionLabel}
                </Button>
              ) : null}
              {routineActions.map((action) => renderAction(action))}
            </ButtonGroup>
          ) : null}
          {hasStateActions ? (
            <ButtonGroup className="detail-action-group max-w-full flex-wrap" aria-label="State-changing actions">
              <span className="px-2 text-sm text-muted-foreground">State changes</span>
              {canEdit ? (
                <Button type="button" size="sm" onClick={onEdit} disabled={actionPending}>edit</Button>
              ) : null}
              {stateActions.map((action) => renderAction(action))}
            </ButtonGroup>
          ) : null}
        </div>
      ) : null}

      {hasDangerActions ? (
        <section className="detail-danger-zone" aria-labelledby={dangerTitleId}>
          <h3 id={dangerTitleId}>Danger zone</h3>
          <ButtonGroup className="detail-action-group max-w-full flex-wrap" aria-label="Destructive actions">
            {dangerActions.map((action) => renderAction(action, "destructive"))}
            {canDelete ? (
              <Button type="button" variant="destructive" size="sm" onClick={() => onDelete(sel)} disabled={actionPending}>
                delete
              </Button>
            ) : null}
          </ButtonGroup>
        </section>
      ) : null}

      <dl className="detail-grid">
        {detailBody ? (
          detailBody(sel)
        ) : (
          <>
            {structuredEntries(sel).map(([key, value]) => {
              const link = detail.detailLinks?.[key];
              const hasValue = value !== null && value !== undefined && value !== "";
              const linkVal = link && hasValue ? String(value) : null;
              return (
                <Fragment key={key}>
                  <dt className="text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">{structuredFieldLabel(key)}</dt>
                  <dd className="m-0 break-words text-foreground [overflow-wrap:anywhere]">
                    {!hasValue ? "Not recorded" : detail.detailRenderers?.[key]?.(value, sel) ?? <StructuredValue value={value} />}
                    {linkVal ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Open ${structuredFieldLabel(key)}: ${linkVal}`}
                        onClick={() => link && onOpenPage?.(link.module ?? "vr", link.section, link.label ?? link.section, linkVal)}
                        title={`open ${link?.section ?? ""} ${linkVal}`}
                      >
                        open <ArrowUpRight aria-hidden="true" />
                      </Button>
                    ) : null}
                  </dd>
                </Fragment>
              );
            })}
            {detail.detailEvents ? (
              <>
                <dt className="text-xs text-muted-foreground">Events</dt>
                <dd className="m-0 min-w-0">
                  <EventTimeline
                    endpoint={detail.detailEvents.endpoint.replace(/{([a-zA-Z0-9_]+)}/g, (_match: string, field: string) =>
                      encodeURIComponent(String(sel[field] ?? "")),
                    )}
                    itemsKey={detail.detailEvents.itemsKey}
                  />
                </dd>
              </>
            ) : null}
          </>
        )}
      </dl>
    </>
  );

  if (isMobile) {
    return (
      <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent
          ref={sheetRef}
          side="right"
          showCloseButton={false}
          aria-modal="true"
          initialFocus={closeRef}
          className="data-detail-panel data-detail-panel-mobile w-full min-w-0 max-w-full gap-4 overflow-y-auto overflow-x-hidden p-4 sm:max-w-xl"
        >
          {content(true)}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <section
      className="data-detail-panel"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {content(false)}
    </section>
  );
}
