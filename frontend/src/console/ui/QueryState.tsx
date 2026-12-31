import type { JSX, ReactNode } from "react";

import { apiErrDetail } from "../../api/parse";

export interface QueryStateProps {
  loading?: boolean;
  error?: unknown;
  empty?: boolean;
  emptyTitle?: string;
  emptyText?: string;
  onRetry?: () => void;
  children?: ReactNode;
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
        <p className="ui-query-state__text">{apiErrDetail(error)}</p>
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
