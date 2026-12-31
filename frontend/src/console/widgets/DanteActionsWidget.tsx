import type { JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import type { SessionOperationAction } from "../../api/operations";
import { useSessionPendingOperations } from "../../api/sessions";
import { useChatSession } from "../chatSessionStore";
import type { WidgetProps } from "./types";

/** Read-only backlog of durable operation actions. Approval, rejection, and
 * browser delivery happen in ChatConsole; this widget traverses all history
 * before claiming that the open-operation backlog is complete. */

const CAP = 12;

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

export default function DanteActionsWidget(props: WidgetProps): JSX.Element {
  const sessionId = useChatSession((state) => state.sessionId);
  const messagesQ = useSessionPendingOperations(sessionId);
  const pending = messagesQ.data;
  const newest = pending.slice(0, CAP);
  const omitted = Math.max(0, pending.length - newest.length);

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
  } else if (messagesQ.isError && pending.length === 0) {
    body = (
      <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
        <AlertDescription className="text-xs">failed to load session operations</AlertDescription>
      </Alert>
    );
  } else if (pending.length === 0 && !messagesQ.complete) {
    body = <div role="status" className="text-xs text-muted-foreground">Loading older operations…</div>;
  } else if (pending.length === 0) body = <EmptyMessage>no pending operations</EmptyMessage>;
  else {
    body = (
      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        {messagesQ.isError ? (
          <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
            <AlertDescription className="text-xs">Some operation history could not be loaded. This backlog is incomplete.</AlertDescription>
          </Alert>
        ) : null}
        {!messagesQ.complete && !messagesQ.isError ? (
          <div role="status" className="text-xs text-muted-foreground">Loading older operations…</div>
        ) : null}
        {newest.map(({ action }) => (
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
        {omitted > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">
            Showing the newest {CAP} of {pending.length} loaded open operations; {omitted} more in chat.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="shrink-0 border-b border-border pb-2 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        pending operations{pending.length > 0 ? ` (${pending.length}${messagesQ.complete ? "" : "+"} loaded)` : ""}
      </div>
      {body}
      {sessionId && pending.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-auto shrink-0"
          onClick={props.onReviewInChat}
        >
          View all {pending.length}{messagesQ.complete ? "" : "+"} in chat
        </Button>
      ) : (
        <div className="mt-auto shrink-0 border-t border-border pt-2 text-xs uppercase tracking-[0.12em] text-muted-foreground">
          review in chat
        </div>
      )}
    </Card>
  );
}
