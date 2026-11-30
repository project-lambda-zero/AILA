import type { JSX } from "react";
import { useState } from "react";

import { parseOccurrence, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { Occurrence } from "../../../../api/forensics";
import { Select } from "../formControls";
import { DataTable, DictPanel, KV, stableRecordId } from "../panels";
import type { TableColumn } from "../panels";
import { CONF_OPTIONS, FilterField, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<Occurrence>[] = [
  { field: "source", label: "source", width: 130 },
  { field: "event_type", label: "event", width: 130 },
  { field: "description", label: "description" },
  { field: "recorded_at", label: "recorded", width: 200 },
];

const occurrenceId = (row: Occurrence): string => stableRecordId(row);

export function OccurrencesTab({ projectId }: TabProps): JSX.Element {
  const [minConf, setMinConf] = useState("medium");
  const q = useForensicsQuery(
    projectId,
    ["occurrences", minConf],
    `/forensics/projects/${projectId}/occurrences?min_confidence=${minConf}&limit=2000`,
    (raw) => parseRows(raw, parseOccurrence),
  );
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, occurrenceId, !q.isLoading && !q.isError);
  const state = queryState(q, "no confident findings without event-time.", "/occurrences", rows.length === 0);
  return (
    <TableWithDetail
      title="occurrences"
      tag={`${rows.length}`}
      right={
        <FilterField label="min confidence">
          <Select ariaLabel="Occurrence minimum confidence" value={minConf} onChange={setMinConf} options={CONF_OPTIONS} />
        </FilterField>
      }
      table={state ?? <DataTable rows={rows} columns={COLS} selectedId={selectedId} onSelect={toggleRow} idOf={occurrenceId} />}
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV
            entries={[
              ["source", row.source],
              ["event type", row.event_type],
              ["description", row.description],
              ["artifact id", row.artifact_id],
              ["from investigation", row.source_investigation_id],
              ["recorded at", row.recorded_at],
            ]}
          />
          <div>
            <div className={detailCaption}>data</div>
            <DictPanel data={row.data} initialOpen />
          </div>
        </div>
      )}
    />
  );
}
