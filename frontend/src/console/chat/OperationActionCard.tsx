import type { JSX } from "react";

import type { SessionOperationAction } from "../../api/operations";
import OperationResultView, { OperationStatusBadge } from "./OperationResultView";

export default function OperationActionCard({
  action,
  onReview,
}: {
  action: SessionOperationAction;
  onReview: (action: SessionOperationAction) => void;
}): JSX.Element {
  const reviewLabel = action.status === "pending" || action.status === "pending_approval" ? "review approval"
    : action.status === "requires_ui" || action.status === "ready" ? "open browser delivery"
      : "view operation";
  return (
    <article className="chat-operation" data-operation-id={action.operation_id}>
      <div className="chat-operation__head">
        <OperationStatusBadge status={action.status} />
        <span className={`operation-risk operation-risk--${action.risk}`}>{action.risk}</span>
        <span className="operation-chip">{action.delivery}</span>
      </div>
      <strong>{action.label}</strong>
      {action.summary ? <p>{action.summary}</p> : null}
      <code>{action.operation_id}</code>
      <OperationResultView result={action.result} error={action.error} />
      <div className="chat-message__actions">
        <button type="button" className="chat-message__action" onClick={() => onReview(action)}>
          {reviewLabel}
        </button>
      </div>
    </article>
  );
}
