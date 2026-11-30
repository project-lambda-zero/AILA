/** DataPage record detail: persistent identity, mobile focus management,
 * grouped actions and danger zone, action errors, field grid with detail
 * links, and the optional bespoke body or event timeline. */

import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { JSX, KeyboardEvent, ReactNode } from "react";

import { inertOutside } from "../../useDialogFocus";
import { StatusBadge } from "../badges";
import { EventTimeline } from "../EventTimeline";
import StructuredValue from "../StructuredValue";
import type { DataRow, PageAction, PageDetailConfig } from "./types";

const FOCUSABLE = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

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
}

export function DetailPanel(props: DetailPanelProps): JSX.Element {
  const {
    row: sel, detail, detailBody, rowActions, onAction, actionPending,
    canEdit, onEdit, canDelete, onDelete, onOpenViewer, onOpenPage, onClose,
  } = props;
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const dangerTitleId = useId();
  const [isMobile, setIsMobile] = useState(false);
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
  }, [recordId, recordName]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 900px)");
    const update = (): void => setIsMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!isMobile || !panelRef.current) return;
    return inertOutside(panelRef.current);
  }, [isMobile]);

  const routineActions = rowActions.filter((a) => !a.destructive && (a.download || a.method === "GET"));
  const stateActions = rowActions.filter((a) => !a.destructive && !a.download && a.method !== "GET");
  const dangerActions = rowActions.filter((a) => a.destructive);
  const hasRoutineActions = Boolean(detail.rowViewer) || routineActions.length > 0;
  const hasStateActions = canEdit || stateActions.length > 0;
  const hasDangerActions = canDelete || dangerActions.length > 0;

  const renderAction = (a: PageAction, className: string): JSX.Element => (
    <button
      key={a.label}
      type="button"
      className={className}
      onClick={() => onAction(a, sel)}
      disabled={actionPending}
    >
      {a.label}
    </button>
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (!isMobile || event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) =>
        !element.hasAttribute("hidden") &&
        element.getAttribute("aria-hidden") !== "true" &&
        (element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !panel.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <section
      ref={panelRef}
      className="data-detail-panel"
      role={isMobile ? "dialog" : undefined}
      aria-modal={isMobile ? true : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="data-panel-title">
        <div className="detail-identity">
          <h2 id={titleId} className="data-panel-heading">{recordName ?? recordId ?? "Record details"}</h2>
          <span>ID {recordId ?? "Not recorded"}</span>
          {sel["status"] != null ? <StatusBadge value={sel["status"]} /> : null}
        </div>
        <button
          ref={closeRef}
          type="button"
          className="button-ghost"
          onClick={onClose}
          title="Close detail (Escape)"
        >
          Back to list
        </button>
      </div>

      {hasRoutineActions || hasStateActions ? (
        <div className="detail-actions">
          {hasRoutineActions ? (
            <div className="detail-action-group" role="group" aria-label="Routine actions">
              <span>View</span>
              {detail.rowViewer ? (
                <button type="button" className="button-ghost" onClick={() => onOpenViewer(sel)}>
                  {detail.rowViewer.actionLabel}
                </button>
              ) : null}
              {routineActions.map((a) => renderAction(a, "button-ghost"))}
            </div>
          ) : null}
          {hasStateActions ? (
            <div className="detail-action-group" role="group" aria-label="State-changing actions">
              <span>State changes</span>
              {canEdit ? (
                <button type="button" className="button-primary" onClick={onEdit} disabled={actionPending}>
                  edit
                </button>
              ) : null}
              {stateActions.map((a) => renderAction(a, "button-ghost"))}
            </div>
          ) : null}
        </div>
      ) : null}

      {hasDangerActions ? (
        <section className="detail-danger-zone" aria-labelledby={dangerTitleId}>
          <h3 id={dangerTitleId}>Danger zone</h3>
          <div className="detail-action-group" role="group" aria-label="Destructive actions">
            {dangerActions.map((a) => renderAction(a, "button-danger"))}
            {canDelete ? (
              <button type="button" className="button-danger" onClick={() => onDelete(sel)} disabled={actionPending}>
                delete
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="detail-grid">
        {detailBody ? (
          detailBody(sel)
        ) : (
          <>
            {Object.entries(sel).map(([k, v]) => {
              const link = detail.detailLinks?.[k];
              const hasValue = v !== null && v !== undefined && v !== "";
              const linkVal = link && hasValue ? String(v) : null;
              return (
                <Fragment key={k}>
                  <span>{k}</span>
                  <span>
                    {!hasValue ? "Not recorded" : detail.detailRenderers?.[k]?.(v, sel) ?? <StructuredValue value={v} />}
                    {linkVal ? (
                      <button
                        type="button"
                        className="button-ghost"
                        onClick={() => link && onOpenPage?.(link.module ?? "vr", link.section, link.label ?? link.section, linkVal)}
                        title={`open ${link?.section ?? ""} ${linkVal}`}
                      >
                        {"open \u25b8"}
                      </button>
                    ) : null}
                  </span>
                </Fragment>
              );
            })}
            {detail.detailEvents ? (
              <>
                <span>events</span>
                <span>
                  <EventTimeline
                    endpoint={detail.detailEvents.endpoint.replace(/{([a-zA-Z0-9_]+)}/g, (_m: string, f: string) =>
                      encodeURIComponent(String(sel[f] ?? "")),
                    )}
                    itemsKey={detail.detailEvents.itemsKey}
                  />
                </span>
              </>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
