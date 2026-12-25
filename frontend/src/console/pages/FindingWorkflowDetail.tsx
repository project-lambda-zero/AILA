import type { JSX } from "react";

import { readNum, readStr } from "../../api/parse";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { KvGrid } from "./admin/kit";
import { FindingWorkflowHistory } from "./FindingWorkflowHistory";
import StructuredValue from "./StructuredValue";

/** Shared DataPage detail body for VR and malware finding rows. Their existing
 * module-scoped transition actions remain in the detail header. */
export function FindingWorkflowDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const findingId = readStr(row, "id") ?? readNum(row, "id");
  const observedState = readStr(row, "workflow_state");
  return (
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={Object.entries(row).map(([key, value]) => [key.replaceAll("_", " "), <StructuredValue key={key} value={value} />])} />
      {findingId === null ? (
        <Empty className="min-h-20 p-3"><EmptyHeader><EmptyTitle>finding workflow unavailable; row has no finding id</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <FindingWorkflowHistory findingId={findingId} observedState={observedState} />
      )}
    </div>
  );
}
