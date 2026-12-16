import { useMemo, type JSX } from "react";

import type { SessionOperationAction } from "../../api/operations";
import { useSessionMessages, type SessionMessage } from "../../api/sessions";
import { useChatSession } from "../chatSessionStore";
import { css } from "../css";
import type { WidgetProps } from "./types";

/** Read-only backlog of durable operation actions. Approval, rejection, and
 * browser delivery happen in ChatConsole; no local acted-message set filters
 * this view, so reloads show the same server-owned state. */

const CAP = 12;
const OPEN_STATUSES = new Set(["pending", "pending_approval", "ready", "requires_ui", "running"]);

interface Pending {
  action: SessionOperationAction;
  createdAt?: string;
}

function collectPending(messages: SessionMessage[]): Pending[] {
  const out: Pending[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const action of message.actions ?? []) {
      if (OPEN_STATUSES.has(action.status)) out.push({ action, createdAt: message.created_at });
    }
  }
  out.reverse();
  return out.slice(0, CAP);
}

export default function DanteActionsWidget(_props: WidgetProps): JSX.Element {
  const sessionId = useChatSession((state) => state.sessionId);
  const messagesQ = useSessionMessages(sessionId);
  const pending = useMemo(() => collectPending(messagesQ.data?.items ?? []), [messagesQ.data?.items]);

  const rootStyle = css(
    "flex:1;min-height:0;display:flex;flex-direction:column;overflow:auto;padding:calc(var(--space-1) * 2.5) var(--space-3);background:var(--surface-card);font-family:var(--font-mono);color:var(--text-primary);",
  );
  const labelStyle = css(
    "flex:0 0 auto;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-muted);padding-bottom:var(--space-2);border-bottom:1px solid var(--border-faint);margin-bottom:var(--space-2);",
  );
  const messageStyle = css("font-size:13px;color:var(--text-muted);letter-spacing:0.02em;padding:calc(var(--space-1) * 1.5) calc(var(--space-1) / 2);");
  const listStyle = css("display:flex;flex-direction:column;gap:calc(var(--space-1) * 1.5);flex:1;min-height:0;");
  const rowStyle = css(
    "display:flex;flex-direction:column;gap:var(--space-1);padding:calc(var(--space-1) * 1.75) var(--space-2);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);",
  );
  const rowHeadStyle = css("display:flex;align-items:center;gap:var(--space-2);");
  const labelTextStyle = css(
    "flex:1;min-width:0;font-size:13px;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
  );
  const summaryStyle = css("font-size:13px;color:var(--text-muted);letter-spacing:0.02em;line-height:1.35;");
  const metaStyle = css("font-size:12px;color:var(--text-faint);overflow-wrap:anywhere;");
  const footerStyle = css(
    "flex:0 0 auto;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:var(--text-faint);padding-top:var(--space-2);margin-top:var(--space-2);border-top:1px solid var(--border-faint);",
  );
  const pillStyle = (risk: SessionOperationAction["risk"]) => {
    const tone = risk === "read" ? "var(--status-info)"
      : risk === "destructive" ? "var(--status-err)"
        : risk === "write" ? "var(--status-ok)" : "var(--status-warn)";
    return css(
      `flex:0 0 auto;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;padding:calc(var(--space-1) / 2) calc(var(--space-1) * 1.5);border:1px solid ${tone};color:${tone};border-radius:2px;`,
    );
  };

  let body: JSX.Element;
  if (!sessionId) body = <div style={messageStyle}>no active chat session</div>;
  else if (messagesQ.isLoading) body = <div style={messageStyle}>loading...</div>;
  else if (messagesQ.isError) body = <div style={messageStyle}>failed to load session messages</div>;
  else if (pending.length === 0) body = <div style={messageStyle}>no pending operations</div>;
  else {
    body = (
      <div style={listStyle}>
        {pending.map(({ action }) => (
          <div key={action.id} style={rowStyle}>
            <div style={rowHeadStyle}>
              <span style={pillStyle(action.risk)}>{action.risk}</span>
              <span style={labelTextStyle}>{action.label}</span>
            </div>
            {action.summary ? <div style={summaryStyle}>{action.summary}</div> : null}
            <div style={metaStyle}>{action.status} · {action.delivery} · {action.operation_id}</div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={rootStyle}>
      <div style={labelStyle}>pending operations</div>
      {body}
      <div style={footerStyle}>review in chat</div>
    </div>
  );
}
