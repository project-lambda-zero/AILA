/** RecentFindingsWidget -- merged recent findings across vulnerability + vr + malware.
 *
 * No cross-module endpoint exists. We fan out one useQuery per module and
 * merge client-side, tolerating individual failures. Sort by best-available
 * timestamp desc, take top 10. Each row is a button that deep-links via
 * `props.onOpenPage(module, "findings", ...)`. */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import type { VulnFinding, VulnFindingsPage } from "../../api/vulnerability";
import { shortCaseId } from "../ids";
import { QueryState } from "../ui";
import type { WidgetProps } from "./types";

interface VrFindingLike {
  id: string | null;
  cvss_score: number | null;
  crash_type: string | null;
  reported_at: string | null;
  workflow_state?: string;
}

interface MalwareFindingLike {
  id: string;
  kind: string;
  confidence: string;
  created_at: string | null;
  updated_at: string | null;
  workflow_state?: string;
}

type SeverityBand = "critical" | "high" | "medium" | "low" | "unrated";

interface Row {
  module: string;
  id: string;
  shortId: string;
  severity: SeverityBand;
  confidence?: string;
  ts: string | null;
}

function severityFromLabel(label: string | null | undefined): SeverityBand {
  const v = (label ?? "").toLowerCase();
  if (v === "critical") return "critical";
  if (v === "high") return "high";
  if (v === "medium") return "medium";
  if (v === "low") return "low";
  return "unrated";
}

function severityFromCvss(score: number | null): SeverityBand {
  if (score == null) return "unrated";
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  if (score > 0) return "low";
  return "unrated";
}

function toneFor(sev: SeverityBand): string {
  if (sev === "critical" || sev === "high") return "var(--status-warn)";
  if (sev === "medium") return "var(--status-info)";
  return "var(--text-muted)";
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function RecentFindingsWidget(props: WidgetProps): JSX.Element {
  const vulnQ = useQuery({
    queryKey: ["widget", "recent-findings", "vulnerability"],
    queryFn: () => apiFetch<VulnFindingsPage>("/vulnerability/findings?limit=25"),
    staleTime: 30000,
  });
  const vrQ = useQuery({
    queryKey: ["widget", "recent-findings", "vr"],
    queryFn: () => apiFetch<VrFindingLike[]>("/vr/findings?limit=25"),
    staleTime: 30000,
  });
  const malQ = useQuery({
    queryKey: ["widget", "recent-findings", "malware"],
    queryFn: () => apiFetch<MalwareFindingLike[]>("/malware/findings?limit=25"),
    staleTime: 30000,
  });

  const rows: Row[] = [];
  if (vulnQ.data?.items) {
    for (const finding of vulnQ.data.items as VulnFinding[]) {
      const id = finding.id == null ? "" : String(finding.id);
      rows.push({
        module: "vulnerability",
        id,
        shortId: finding.cve_id ?? (id ? `#${id}` : "Unknown finding"),
        severity: severityFromLabel(finding.severity),
        ts: finding.created_at,
      });
    }
  }
  if (vrQ.data) {
    for (const finding of vrQ.data) {
      const id = finding.id ?? "";
      rows.push({
        module: "vr",
        id,
        shortId: id ? shortCaseId("vr", id) : "Unknown finding",
        severity: severityFromCvss(finding.cvss_score),
        ts: finding.reported_at,
      });
    }
  }
  if (malQ.data) {
    for (const finding of malQ.data) {
      rows.push({
        module: "malware",
        id: finding.id,
        shortId: shortCaseId("malware", finding.id),
        severity: "unrated",
        confidence: finding.confidence,
        ts: finding.updated_at ?? finding.created_at,
      });
    }
  }

  rows.sort((a, b) => {
    if (!a.ts && !b.ts) return 0;
    if (!a.ts) return 1;
    if (!b.ts) return -1;
    return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0;
  });
  const top = rows.slice(0, 10);
  const pending = [
    vulnQ.isLoading ? "vulnerability" : null,
    vrQ.isLoading ? "VR" : null,
    malQ.isLoading ? "malware" : null,
  ].filter((source): source is string => source !== null);
  const failures = [
    vulnQ.isError ? "vulnerability" : null,
    vrQ.isError ? "VR" : null,
    malQ.isError ? "malware" : null,
  ].filter((source): source is string => source !== null);

  const retry = (): void => {
    void vulnQ.refetch();
    void vrQ.refetch();
    void malQ.refetch();
  };

  return (
    <div className="widget-body" role="region" aria-label="Recent findings content" tabIndex={0}>
      {rows.length > 10 ? <p className="widget-body__meta">Showing the 10 newest of {rows.length} loaded findings.</p> : null}
      {pending.length > 0 && !(top.length === 0 && pending.length === 3) ? (
        <p className="widget-body__value" role="status">
          {top.length > 0 ? "Refreshing" : "Loading"} findings from {pending.join(", ")}…
        </p>
      ) : null}
      {failures.length > 0 && !(top.length === 0 && failures.length === 3) ? (
        <div className="widget-body__notice" role="alert">
          <p>
            Could not load {failures.join(", ")} findings.
            {top.length > 0 ? " Showing the last loaded findings." : " Results from other sources remain available."}
          </p>
          <button type="button" className="widget-button" onClick={retry}>Retry all sources</button>
        </div>
      ) : null}
      <QueryState
        loading={top.length === 0 && pending.length === 3}
        error={top.length === 0 && failures.length === 3 ? "Could not load findings from vulnerability, VR, or malware. Retry all sources." : null}
        empty={top.length === 0 && pending.length === 0 && failures.length < 3}
        emptyTitle="No findings"
        emptyText="No recent findings are available from the sources that loaded."
        onRetry={retry}
      >
        <ul className="widget-record-list">
          {top.map((row, index) => (
            <li key={`${row.module}:${row.id || `unknown-${index}`}`}>
              <button
                type="button"
                className="widget-record"
                onClick={() => props.onOpenPage(row.module, "findings", `${row.module} · findings`)}
                aria-label={`Open ${row.module} findings; ${row.shortId}; ${row.severity} severity`}
              >
                <span className="widget-record__line">
                  <span className="widget-status" style={{ color: toneFor(row.severity) }}>
                    {row.severity} severity
                  </span>
                  <span className="widget-body__meta">{row.ts ? fmtWhen(row.ts) : "Time unavailable"}</span>
                </span>
                <span className="widget-record__id">{row.shortId}</span>
                <span className="widget-body__meta">
                  {row.module}{row.confidence ? ` · Confidence: ${row.confidence}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </QueryState>
    </div>
  );
}
