import type { JSX } from "react";
import { useState } from "react";

import { parseRows, parseTimelineEntry, useForensicsQuery } from "../../../../api/forensics";
import type { TimelineEntry } from "../../../../api/forensics";
import { Select } from "../formControls";
import { DataTable, DictPanel, KV, stableRecordId } from "../panels";
import type { TableColumn } from "../panels";
import { CONF_OPTIONS, FilterField, TableWithDetail, detailCaption, queryState, useStableRowSelection } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<TimelineEntry>[] = [
  { field: "timestamp", label: "timestamp", width: 200 },
  { field: "source", label: "source", width: 130 },
  { field: "event_type", label: "event", width: 130 },
  { field: "description", label: "description" },
];

const timelineId = (row: TimelineEntry): string => stableRecordId(row);

export function TimelineTab({ projectId }: TabProps): JSX.Element {
  const [minConf, setMinConf] = useState("medium");
  const q = useForensicsQuery(
    projectId,
    ["timeline", minConf],
    `/forensics/projects/${projectId}/timeline?min_confidence=${minConf}&limit=2000`,
    (raw) => parseRows(raw, parseTimelineEntry),
  );
  const rows = q.data ?? [];
  const { selectedId, selected: sel, toggleRow, close } = useStableRowSelection(rows, timelineId, !q.isLoading && !q.isError);
  const state = queryState(q, "no time-anchored events at this confidence.", "/timeline", rows.length === 0);
  return (
    <TableWithDetail
      title="timeline"
      tag={`${rows.length} events`}
      right={
        <FilterField label="min confidence">
          <Select ariaLabel="Timeline minimum confidence" value={minConf} onChange={setMinConf} options={CONF_OPTIONS} />
        </FilterField>
      }
      table={state ?? <DataTable rows={rows} columns={COLS} selectedId={selectedId} onSelect={toggleRow} idOf={timelineId} />}
      detail={sel}
      detailId={selectedId}
      onClose={close}
      detailRenderer={(row) => (
        <div className="forensics-detail-body">
          <KV
            entries={[
              ["timestamp", row.timestamp],
              ["origin", row.timestamp_origin],
              ["source", row.source],
              ["event type", row.event_type],
              ["description", row.description],
              ["artifact id", row.artifact_id],
              ["from investigation", row.source_investigation_id],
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
