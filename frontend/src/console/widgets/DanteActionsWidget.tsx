import { useMemo, type JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import type { SessionOperationAction } from "../../api/operations";
import { useSessionMessages, type SessionMessage } from "../../api/sessions";
import { useChatSession } from "../chatSessionStore";
import type { WidgetProps } from "./types";

/** Read-only backlog of durable operation actions. Approval, rejection, and
 * browser delivery happen in ChatConsole; no local acted-message set filters
 * this view, so reloads show the same server-owned state. */

const CAP = 12;
const OPEN_STATUSES: Record<string, true> = {
  pending: true,
  pending_approval: true,
  ready: true,
  requires_ui: true,
  running: true,
};

interface Pending {
  action: SessionOperationAction;
  createdAt?: string;
}

function collectPending(messages: SessionMessage[]): Pending[] {
  const out: Pending[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const action of message.actions ?? []) {
      if (OPEN_STATUSES[action.status]) out.push({ action, createdAt: message.created_at });
    }
  }
  out.reverse();
  return out.slice(0, CAP);
}

function riskTone(risk: SessionOperationAction["risk"]): string {
  if (risk === "read") return "border-chart-2/40 text-chart-2";
  if (risk === "destructive") return "border-destructive/40 text-destructive";
  if (risk === "write") return "border-chart-3/40 text-chart-3";
  return "border-chart-4/40 text-chart-4";
}

function EmptyMessage({ children }: { children: string }): JSX.Element {
  return (
    <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
      <EmptyHeader className="max-w-none items-start">
        <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">{children}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

export default function DanteActionsWidget(_props: WidgetProps): JSX.Element {
  const sessionId = useChatSession((state) => state.sessionId);
  const messagesQ = useSessionMessages(sessionId);
  const pending = useMemo(() => collectPending(messagesQ.data?.items ?? []), [messagesQ.data?.items]);

  let body: JSX.Element;
  if (!sessionId) body = <EmptyMessage>no active chat session</EmptyMessage>;
  else if (messagesQ.isLoading) {
    body = (
      <div className="flex flex-col gap-2" role="status">
        <span className="sr-only">loading...</span>
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  } else if (messagesQ.isError) {
    body = (
      <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
        <AlertDescription className="text-xs">failed to load session messages</AlertDescription>
      </Alert>
    );
  } else if (pending.length === 0) body = <EmptyMessage>no pending operations</EmptyMessage>;
  else {
    body = (
      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        {pending.map(({ action }) => (
          <Card key={action.id} size="sm" className="shrink-0 gap-1 rounded-md bg-muted/30 p-2">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className={`font-mono text-[11px] font-normal uppercase ${riskTone(action.risk)}`}>
                {action.risk}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{action.label}</span>
            </div>
            {action.summary ? <div className="text-[13px] leading-snug text-muted-foreground">{action.summary}</div> : null}
            <div className="text-xs break-anywhere text-muted-foreground">
              {action.status} · {action.delivery} · {action.operation_id}
            </div>
          </Card>
        ))}
      </div>
    );
  }

  return (
    <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="shrink-0 border-b border-border pb-2 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        pending operations
      </div>
      {body}
      <div className="mt-auto shrink-0 border-t border-border pt-2 text-xs uppercase tracking-[0.12em] text-muted-foreground">
        review in chat
      </div>
    </Card>
  );
}
