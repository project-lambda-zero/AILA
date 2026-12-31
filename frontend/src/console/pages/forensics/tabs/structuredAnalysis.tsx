/**
 * Network and registry analysis tabs: one multi-section payload per route,
 * a section switcher, optional stats block, and an auto-column table over
 * the selected section's tool-emitted rows.
 */
import type { JSX } from "react";
import { useMemo, useState } from "react";

import { parseStructuredAnalysis, useForensicsQuery } from "../../../../api/forensics";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CtlBtn, DataTable, DictPanel, Panel, renderValue } from "../panels";
import type { TableColumn } from "../panels";
import { detailCaption } from "./shared";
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
  ["shimcache", "shimcache"],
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
  if (q.isLoading) return (
    <div className="forensics-empty-note gap-2" role="status">
      <Spinner aria-hidden="true" />
      <span>{"loading…"}</span>
    </div>
  );
  if (q.isError) {
    const msg = q.error instanceof Error ? q.error.message : "request failed";
    return (
      <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
        <AlertDescription className="forensics-query-error-message">could not load {title}: {msg}</AlertDescription>
        <AlertAction className="static">
          <CtlBtn label="Retry" ariaLabel={`Retry ${title}`} tone="accent" onClick={() => void q.refetch()} />
        </AlertAction>
      </Alert>
    );
  }
  const data = q.data;
  if (!data) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader><EmptyTitle>no data.</EmptyTitle></EmptyHeader>
    </Empty>
  );
  const rows = data.sections[active] ?? [];
  const stats = data.stats;

  return (
    <Tabs value={active} onValueChange={setActive} className="contents">
      <Panel
        title={title}
        tag={`${sections.length} sections`}
        right={
          <TabsList variant="line" aria-label={`${title} sections`} className="forensics-section-switcher h-auto min-h-8">
            {sections.map(([key, label]) => {
              const count = data.sections[key]?.length ?? 0;
              return (
                <TabsTrigger key={key} value={key} className="forensics-section-button min-h-8 flex-none">
                  {label} {count ? `· ${count}` : ""}
                </TabsTrigger>
              );
            })}
          </TabsList>
        }
      >
        <TabsContent value={active} className="contents">
          <div className="forensics-structured-body">
            {stats && Object.keys(stats).length ? (
              <div>
                <div className={detailCaption}>stats</div>
                <DictPanel data={stats} initialOpen />
              </div>
            ) : null}
            <div>
              <div className={detailCaption}>{sections.find(([key]) => key === active)?.[1] ?? active}</div>
              {rows.length === 0 ? (
                <Empty className="forensics-inline-note min-h-16 border-0 p-3">
                  <EmptyHeader><EmptyTitle>no rows in this section.</EmptyTitle></EmptyHeader>
                </Empty>
              ) : <SectionAutoTable rows={rows} />}
            </div>
          </div>
        </TabsContent>
      </Panel>
    </Tabs>
  );
}

/** The compact table projects at most ten fields discovered across every row.
 * Each row also has a lazy full-record disclosure, including fields omitted
 * from the projection and nested values from mixed schemas. */
function FullRecordDisclosure({ row, index }: { row: Record<string, unknown>; index: number }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details className="forensics-full-record" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Full record {index + 1}</summary>
      {open ? <DictPanel data={row} initialOpen /> : null}
    </details>
  );
}

function SectionAutoTable({ rows }: { rows: Record<string, unknown>[] }): JSX.Element {
  const allKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows) for (const key of Object.keys(row)) keys.add(key);
    return [...keys];
  }, [rows]);
  const visibleKeys = useMemo(() => allKeys.slice(0, 10), [allKeys]);
  const cols = useMemo<TableColumn<Record<string, unknown>>[]>(() => visibleKeys.map((k) => {
    const values = rows.map((row) => row[k]).filter((value) => value !== null && value !== undefined && value !== "");
    const numeric = values.length > 0 && values.every((value) =>
      typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)),
    );
    return {
      field: k,
      label: k.replace(/_/g, " "),
      numeric,
      render: (row) => {
        const v = row[k];
        if (v === null || v === undefined || v === "") return <span className="forensics-missing">Not recorded</span>;
        if (typeof v === "object") return renderValue(v);
        return String(v);
      },
    };
  }), [rows, visibleKeys]);
  const omitted = allKeys.length - visibleKeys.length;
  return (
    <>
      <Alert className="forensics-table-truncation mb-2">
        <AlertTitle>{omitted > 0 ? "Compact field projection" : "Complete field projection"}</AlertTitle>
        <AlertDescription>
          Showing {visibleKeys.length} of {allKeys.length} fields{omitted > 0 ? `; ${omitted} discovered fields omitted from the compact columns` : ""}. Open any Full record disclosure below to inspect every authorized field, including nested values.
        </AlertDescription>
      </Alert>
      <DataTable rows={rows} columns={cols} />
      <section className="forensics-full-records" aria-label="Full structured analysis records">
        {rows.map((row, index) => <FullRecordDisclosure key={index} row={row} index={index} />)}
      </section>
    </>
  );
}
