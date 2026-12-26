/** The DataPage detail panel: header actions (edit/delete/row viewer/row
 * actions), the action error strip, and the field grid with detail links and
 * the optional event timeline. */

import type { JSX, ReactNode } from "react";

import { css } from "../../css";
import { Panel } from "../../ui/Panel";
import { StatusBadge } from "../badges";
import { EventTimeline } from "../EventTimeline";
import StructuredValue from "../StructuredValue";
import { actionBtn, H_WARN } from "./styles";
import type { DataRow, PageAction, PageDetailConfig } from "./types";

export interface DetailPanelProps {
  row: DataRow;
  name: string;
  detail: PageDetailConfig;
  /** Rendered instead of the generic field grid (bespoke drill-down body). */
  detailBody?: (row: DataRow) => ReactNode;
  rowActions: PageAction[];
  onAction: (a: PageAction, row: DataRow) => void;
  actionPending: boolean;
  actionError: Error | null;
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
    row, name, detail, detailBody, rowActions, onAction, actionPending, actionError,
    canEdit, onEdit, canDelete, onDelete, onOpenViewer, onOpenPage, onClose,
  } = props;
  const actions = (
    <>
      <button type="button" className="dp-detail-back" onClick={onClose}>Back to records</button>
      {canEdit ? <button type="button" className="dp-detail-action" onClick={onEdit}>Edit</button> : null}
      {canDelete ? (
        <button
          type="button"
          onClick={() => onDelete(row)}
          style={css(`min-height:32px;padding:var(--space-1,4px) var(--space-3,12px);border:1px solid color-mix(in srgb,${H_WARN} 40%,transparent);border-radius:2px;background:transparent;color:${H_WARN};font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;`)}
        >
          Delete
        </button>
      ) : null}
      {detail.rowViewer ? (
        <button type="button" className="dp-detail-action" onClick={() => onOpenViewer(row)}>
          {detail.rowViewer.actionLabel}
        </button>
      ) : null}
      {rowActions.map((action) => (
        <button
          key={action.label}
          type="button"
          onClick={() => onAction(action, row)}
          disabled={actionPending}
          style={actionBtn(action, "var(--space-1,4px) var(--space-3,12px)")}
        >
          {action.label}
        </button>
      ))}
      <button type="button" className="dp-detail-close" onClick={onClose} aria-label={`Close details for ${name}`}>Close</button>
    </>
  );

  return (
    <Panel title={name} status={row["status"] != null ? <StatusBadge value={row["status"]} /> : null} actions={actions} padding="none" className="dp-data-panel dp-data-detail">
      {actionError ? (
        <div role="alert" style={css("padding:var(--space-2,8px) var(--space-3,12px);border:1px solid var(--status-err);background:color-mix(in srgb,var(--status-err) 10%,transparent);color:var(--status-err);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);overflow-wrap:anywhere;")}>
          {actionError.message}
        </div>
      ) : null}
      <div className="dp-detail-scroll">
        {detailBody ? (
          <div className="dp-detail-bespoke">{detailBody(row)}</div>
        ) : (
          <dl className="dp-detail-fields">
            {Object.entries(row).map(([field, value]) => {
              const link = detail.detailLinks?.[field];
              const linkValue = link && value != null && String(value) !== "" ? String(value) : null;
              return (
                <div key={field} className="dp-detail-field">
                  <dt>{field.replace(/_/g, " ")}</dt>
                  <dd>
                    {detail.detailRenderers?.[field]?.(value, row) ?? <StructuredValue value={value} />}
                    {linkValue ? (
                      <button
                        type="button"
                        onClick={() => link && onOpenPage?.(link.module ?? "vr", link.section, link.label ?? link.section, linkValue)}
                        style={css("min-height:32px;padding:var(--space-1,4px) var(--space-3,12px);border:1px solid color-mix(in srgb,var(--accent) 34%,transparent);border-radius:2px;background:transparent;color:var(--accent);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;")}
                      >
                        Open {link?.label ?? link?.section ?? "record"}
                      </button>
                    ) : null}
                  </dd>
                </div>
              );
            })}
            {detail.detailEvents ? (
              <div className="dp-detail-field dp-detail-events">
                <dt>Events</dt>
                <dd>
                  <EventTimeline
                    endpoint={detail.detailEvents.endpoint.replace(/{([a-zA-Z0-9_]+)}/g, (_match: string, field: string) =>
                      encodeURIComponent(String(row[field] ?? "")),
                    )}
                    itemsKey={detail.detailEvents.itemsKey}
                  />
                </dd>
              </div>
            ) : null}
          </dl>
        )}
      </div>
    </Panel>
  );
}
