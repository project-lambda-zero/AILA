/**
 * Network and registry analysis tabs: one multi-section payload per route,
 * a section switcher, optional stats block, and an auto-column table over
 * the selected section's tool-emitted rows.
 */
import type { JSX } from "react";
import { useMemo, useState } from "react";

import { parseStructuredAnalysis, useForensicsQuery } from "../../../../api/forensics";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";
import { Panel } from "../../../ui/Panel";
import { Select } from "../formControls";
import { DataTable, DictPanel, renderValue } from "../panels";
import type { TableColumn } from "../panels";
import { FilterField, TableWithDetail } from "./shared";
import type { TabProps } from "./shared";

/** [payload key, section label] pairs in display order. */
type SectionDefs = readonly (readonly [string, string])[];

const NETWORK_SECTIONS: SectionDefs = [
  ["protocol_hierarchy", "protocol hierarchy"],
  ["hosts", "hosts"],
  ["sessions", "sessions"],
  ["dns", "dns"],
  ["suspicious_dns", "suspicious dns"],
  ["http_requests", "http requests"],
  ["http_responses", "http responses"],
  ["tls_client_hellos", "tls client hellos"],
  ["unusual_ports", "unusual ports"],
  ["user_agents", "user agents"],
  ["credentials", "credentials"],
  ["beacons", "beacons"],
  ["anomalies", "anomalies"],
  ["commentary", "commentary"],
];

const REGISTRY_SECTIONS: SectionDefs = [
  ["autoruns", "autoruns"],
  ["services", "services"],
  ["installed_software", "installed software"],
  ["user_accounts", "user accounts"],
  ["usb_history", "usb history"],
  ["recent_docs", "recent docs"],
  ["network_interfaces", "network interfaces"],
  ["shellbags", "shellbags"],
  ["amcache", "amcache"],
  ["shimcache", "shimcache"],
  ["bam", "bam"],
  ["security_packages", "security packages"],
];

export function NetworkAnalysisTab({ projectId }: TabProps): JSX.Element {
  return (
    <StructuredAnalysisTab
      projectId={projectId}
      path={`/forensics/projects/${projectId}/network-analysis`}
      queryKey="network-analysis"
      title="network analysis"
      sections={NETWORK_SECTIONS}
      statsKey="stats"
    />
  );
}

export function RegistryAnalysisTab({ projectId }: TabProps): JSX.Element {
  return (
    <StructuredAnalysisTab
      projectId={projectId}
      path={`/forensics/projects/${projectId}/registry-analysis`}
      queryKey="registry-analysis"
      title="registry analysis"
      sections={REGISTRY_SECTIONS}
      statsKey={null}
    />
  );
}

function StructuredAnalysisTab({
  projectId,
  path,
  queryKey,
  title,
  sections,
  statsKey,
}: {
  projectId: string;
  path: string;
  queryKey: string;
  title: string;
  sections: SectionDefs;
  statsKey: string | null;
}): JSX.Element {
  const q = useForensicsQuery(projectId, [queryKey], path, (raw) =>
    parseStructuredAnalysis(
      raw,
      sections.map(([k]) => k),
      statsKey,
    ),
  );
  const [active, setActive] = useState<string>(sections[0][0]);
  if (q.isLoading) return <QueryState loading />;
  if (q.isError) {
    const msg = q.error instanceof Error ? q.error.message : "Request failed";
    return <QueryState error={new Error(`Could not load ${title}: ${msg}`)} onRetry={() => { void q.refetch(); }} />;
  }
  const data = q.data;
  if (!data) return <QueryState empty emptyTitle={`No ${title} data`} />;
  const rows = data.sections[active] ?? [];
  const stats = data.stats;

  return (
    <Panel title={title} eyebrow={`${sections.length} sections`} className="forensics-panel">
      <div style={css("padding:12px;display:flex;flex-direction:column;gap:12px;min-width:0;")}>
        {stats && Object.keys(stats).length ? (
          <section aria-label={`${title} statistics`}>
            <DictPanel data={stats} initialOpen />
          </section>
        ) : null}
        <FilterField label="Analysis section">
          <Select
            value={active}
            onChange={setActive}
            options={sections.map(([id, label]) => ({
              value: id,
              label: `${label} (${data.sections[id]?.length ?? 0})`,
            }))}
          />
        </FilterField>
        <section aria-label={sections.find(([key]) => key === active)?.[1] ?? active} style={css("min-width:0;")}>
          {rows.length === 0 ? (
            <QueryState empty emptyTitle="No rows in this section" emptyText="Choose another section to inspect the collected records." />
          ) : (
            <SectionAutoTable key={active} rows={rows} />
          )}
        </section>
      </div>
    </Panel>
  );
}

/** Columns are the first ten keys seen across the first 60 rows; section
 * rows are open-ended tool records, so no fixed schema applies. */
function SectionAutoTable({ rows }: { rows: Record<string, unknown>[] }): JSX.Element {
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const cols = useMemo<TableColumn<Record<string, unknown>>[]>(() => {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const r of rows.slice(0, 60)) {
      for (const k of Object.keys(r)) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    return keys.slice(0, 10).map((k) => ({
      field: k,
      label: k.replace(/_/g, " "),
      render: (row) => {
        const v = row[k];
        if (v === null || v === undefined) return <span style={css("color:var(--text-faint);")}>{"Unavailable"}</span>;
        if (typeof v === "object") return renderValue(v);
        return String(v);
      },
    }));
  }, [rows]);
  return (
    <TableWithDetail
      title="Section records"
      tag={`${rows.length}`}
      table={<DataTable rows={rows} columns={cols} selected={selected} onSelect={(row) => setSelected((current) => current === row ? null : row)} />}
      detail={selected}
      onClose={() => setSelected(null)}
      detailRenderer={(row) => <DictPanel data={row} initialOpen />}
    />
  );
}
