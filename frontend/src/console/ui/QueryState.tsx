import type { JSX, ReactNode } from "react";

import { asRecord } from "../../api/parse";

export interface QueryStateProps {
  loading?: boolean;
  error?: unknown;
  empty?: boolean;
  emptyTitle?: string;
  emptyText?: string;
  onRetry?: () => void;
  children?: ReactNode;
}

function jsonMessage(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "string") return parsed;
    const record = asRecord(parsed);
    const detail = record?.["detail"];
    const message = record?.["message"];
    if (typeof detail === "string" && detail.trim()) return detail;
    if (typeof message === "string" && message.trim()) return message;
    return "The request failed. Check the request and try again.";
  } catch {
    return null;
  }
}

function readableError(error: unknown): string {
  const record = asRecord(error);
  if (record && typeof record["message"] === "string" && record["message"].trim()) {
    const message = record["message"];
    return jsonMessage(message) ?? message;
  }
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!raw.trim()) return "The request failed. Check your connection and try again.";
  return jsonMessage(raw) ?? raw;
}

/** Consistent, non-focus-stealing async and empty-state presentation. */
export function QueryState({
  loading = false,
  error,
  empty = false,
  emptyTitle = "Nothing here yet",
  emptyText = "There is no content to display.",
  onRetry,
  children,
}: QueryStateProps): JSX.Element {
  if (loading) {
    return (
      <div className="ui-query-state" aria-busy="true">
        <p className="ui-query-state__title" role="status">Loading…</p>
        <div className="ui-query-state__skeletons" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </div>
    );
  }

  if (error !== null && error !== undefined) {
    return (
      <div className="ui-query-state ui-query-state--error" role="alert">
        <h3 className="ui-query-state__title">Couldn’t load this content</h3>
        <p className="ui-query-state__text">{readableError(error)}</p>
        {onRetry ? (
          <div className="ui-query-state__actions">
            <button className="ui-button" type="button" onClick={onRetry}>Retry</button>
          </div>
        ) : null}
      </div>
    );
  }

  if (empty) {
    return (
      <div className="ui-query-state" role="status">
        <h3 className="ui-query-state__title">{emptyTitle}</h3>
        <p className="ui-query-state__text">{emptyText}</p>
      </div>
    );
  }

  return <>{children}</>;
}

export default QueryState;
