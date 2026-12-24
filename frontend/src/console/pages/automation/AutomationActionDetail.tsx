/** Automation action detail body (the "schedule this action" affordance in
 * the /automation/actions catalog detail panel). */

import { ChevronRight } from "lucide-react";
import type { JSX } from "react";

import { Button } from "@/components/ui/button";
import "./automation.css";

export function AutomationActionDetail({
  row,
  onSchedule,
}: {
  row: Record<string, unknown>;
  onSchedule: (actionId: string) => void;
}): JSX.Element {
  const actionId = String(row["action_id"] ?? "");
  const moduleId = String(row["module_id"] ?? "");
  const description = String(row["description"] ?? "");
  const targetKind = String(row["target_kind"] ?? "managed_system");
  const schema = row["param_schema"];
  const declaresArgs = schema && typeof schema === "object";
  return (
    <div className="flex flex-col gap-3">
      <Button className="automation-schedule-action self-start" onClick={() => onSchedule(actionId)} disabled={actionId === ""}>
        schedule this action <ChevronRight aria-hidden="true" />
      </Button>
      <dl className="automation-review-grid grid grid-cols-[120px_1fr] gap-x-3 gap-y-1 text-[13px]">
        <dt className="text-muted-foreground">action</dt><dd className="break-all font-mono">{actionId}</dd>
        <dt className="text-muted-foreground">module</dt><dd>{moduleId}</dd>
        <dt className="text-muted-foreground">description</dt><dd className="break-words">{description}</dd>
        <dt className="text-muted-foreground">target kind</dt><dd>{targetKind.replaceAll("_", " ")}</dd>
        <dt className="text-muted-foreground">arguments</dt>
        <dd>{targetKind === "pentest_target"
          ? "exact campaign authorization required -- configure recurrence from Pentest > Checks"
          : targetKind === "litellm_integration"
            ? "none -- refreshes discovery only and never imports or assesses agents"
            : declaresArgs ? "typed schema declared -- wizard will render a typed form" : "none declared -- wizard falls back to a keyval editor"}</dd>
      </dl>
    </div>
  );
}
