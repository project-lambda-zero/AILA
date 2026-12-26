import { useMemo, type JSX } from "react";

import { useSessionMessages, type DanteAction, type SessionMessage } from "../../api/sessions";
import { useChatSession } from "../chatSessionStore";
import { QueryState } from "../ui";
import type { WidgetProps } from "./types";

/**
 * DanteActionsWidget -- read-only view of pending dante proposals on the live
 * chat session. ChatConsole owns confirm/dismiss; this widget only surfaces
 * what has NOT yet been acted on so the operator can see backlog at a glance
 * without keeping the chat panel open. Every rendered row is a real proposal
 * off the persisted session transcript.
 */

interface Pending {
  messageId: string;
  action: DanteAction;
  createdAt?: string;
}

function collectPending(messages: SessionMessage[], actedIds: string[]): Pending[] {
  const actedSet = new Set(actedIds);
  const out: Pending[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    if (actedSet.has(m.message_id)) continue;
    const actions = m.actions;
    if (!actions || actions.length === 0) continue;
    for (const a of actions) {
      out.push({ messageId: m.message_id, action: a, createdAt: m.created_at });
    }
  }
  // Newest first: session order is ascending by created_at; reverse so the
  // freshest proposal sits at the top of the widget body.
  out.reverse();
  return out;
}

const TONE_CLASS_BY_KIND: Record<DanteAction["kind"], string> = {
  open_wizard: "widget-status--info",
  enqueue_scan: "",
  create_tag: "widget-status--ok",
  delete_tag: "widget-status--warn",
  steer_investigation: "",
};

const LABEL_BY_KIND: Record<DanteAction["kind"], string> = {
  open_wizard: "Open wizard",
  enqueue_scan: "Enqueue scan",
  create_tag: "Create tag",
  delete_tag: "Delete tag",
  steer_investigation: "Steer investigation",
};

export default function DanteActionsWidget(_props: WidgetProps): JSX.Element {
  const sessionId = useChatSession((s) => s.sessionId);
  const actedIds = useChatSession((s) => s.actedMessageIds);
  const q = useSessionMessages(sessionId);

  const pending = useMemo(
    () => collectPending(q.data?.items ?? [], actedIds),
    [q.data?.items, actedIds],
  );

  const hasData = q.data !== undefined;
  const initialError = q.isError && !hasData && !!sessionId;

  return (
    <div className="widget-body" role="region" aria-label="Dante actions content" tabIndex={0}>
      {q.isError && hasData ? (
        <div className="widget-body__notice" role="alert">
          <p>Refresh failed. Showing the last loaded session proposals.</p>
          <button type="button" className="widget-button" onClick={() => void q.refetch()}>Retry</button>
        </div>
      ) : null}
      <QueryState
        loading={!!sessionId && q.isLoading && !hasData}
        error={initialError ? "Could not load session messages. Retry to refresh pending proposals." : null}
        empty={!sessionId || (hasData && pending.length === 0)}
        emptyTitle={sessionId ? "No pending proposals" : "No active chat session"}
        emptyText={sessionId
          ? "New Dante proposals that have not been confirmed or dismissed will appear here."
          : "Start or open a chat session to review Dante proposals."}
        onRetry={() => void q.refetch()}
      >
        <ol className="widget-record-list">
          {pending.map((proposal, index) => (
            <li key={`${proposal.messageId}:${index}`} className="widget-record widget-record--static">
              <div className="widget-record__line">
                <span className={`widget-status ${TONE_CLASS_BY_KIND[proposal.action.kind]}`}>
                  {LABEL_BY_KIND[proposal.action.kind]}
                </span>
                <strong>{proposal.action.label}</strong>
              </div>
              {proposal.action.summary ? <p className="widget-body__value">{proposal.action.summary}</p> : null}
            </li>
          ))}
        </ol>
      </QueryState>
      {sessionId && pending.length > 0 ? (
        <p className="widget-body__meta">Confirm or dismiss these proposals in the chat session.</p>
      ) : null}
    </div>
  );
}
