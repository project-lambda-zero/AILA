import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { SessionOperationAction } from "../../api/operations";
import OperationResultView, { OperationRiskBadge, OperationStatusBadge } from "./OperationResultView";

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
    <Card role="article" data-operation-id={action.operation_id} size="sm" className="w-full min-w-0">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-1.5">
          <OperationStatusBadge status={action.status} />
          <OperationRiskBadge risk={action.risk} />
          <Badge variant="outline">{action.delivery}</Badge>
        </div>
        <CardTitle>{action.label}</CardTitle>
        {action.summary ? <CardDescription>{action.summary}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <code className="max-w-full break-all text-xs text-muted-foreground">{action.operation_id}</code>
        <OperationResultView result={action.result} error={action.error} />
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="button" variant="outline" size="sm" onClick={() => onReview(action)}>
          {reviewLabel}
        </Button>
      </CardFooter>
    </Card>
  );
}
