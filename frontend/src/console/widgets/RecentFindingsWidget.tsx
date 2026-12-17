/** RecentFindingsWidget -- merged recent findings across vulnerability + vr + malware.
 *
 * No cross-module endpoint exists. We fan out one useQuery per module and
 * merge client-side, tolerating individual failures. Sort by best-available
 * timestamp desc, take top 10. Each row is a button that deep-links via
 * `props.onOpenPage(module, "findings", ...)`. */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "../../api/client";
import type { VulnFinding, VulnFindingsPage } from "../../api/vulnerability";
import { shortCaseId } from "../ids";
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
  title: string;
  context: string | null;
  severity: SeverityBand;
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

function severityFromConfidence(conf: string | null | undefined): SeverityBand {
  const v = (conf ?? "").toLowerCase();
  if (v === "exact" || v === "strong") return "high";
  if (v === "medium") return "medium";
  if (v === "caveated") return "low";
  return "unrated";
}

function toneFor(sev: SeverityBand): string {
  if (sev === "critical" || sev === "high") return "border-chart-4/40 text-chart-4";
  if (sev === "medium") return "border-chart-2/40 text-chart-2";
  return "text-muted-foreground";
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
    for (const f of vulnQ.data.items as VulnFinding[]) {
      const idStr = f.id == null ? "" : String(f.id);
      const cve = f.cve_id?.trim() || null;
      const packageName = f.package?.trim();
      const version = f.version?.trim();
      const host = f.host?.trim();
      const packageLabel = packageName ? `${packageName}${version ? `@${version}` : ""}` : null;
      const contextParts = [packageLabel, host].filter((part): part is string => Boolean(part));
      const context = contextParts.length > 0 ? contextParts.join(" \u00b7 ") : null;
      rows.push({
        module: "vulnerability",
        id: idStr,
        title: cve ?? context ?? (idStr ? `#${idStr}` : "?"),
        context: cve ? context : null,
        severity: severityFromLabel(f.severity),
        ts: f.created_at,
      });
    }
  }
  if (vrQ.data) {
    for (const f of vrQ.data) {
      const idStr = f.id ?? "";
      const crashType = f.crash_type?.trim();
      rows.push({
        module: "vr",
        id: idStr,
        title: crashType ? crashType.replace(/_/g, " ") : (idStr ? shortCaseId("vr", idStr) : "?"),
        context: null,
        severity: severityFromCvss(f.cvss_score),
        ts: f.reported_at,
      });
    }
  }
  if (malQ.data) {
    for (const f of malQ.data) {
      const ts = f.updated_at ?? f.created_at;
      const kind = f.kind.trim();
      rows.push({
        module: "malware",
        id: f.id,
        title: kind ? kind.replace(/_/g, " ") : shortCaseId("malware", f.id),
        context: null,
        severity: severityFromConfidence(f.confidence),
        ts,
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

  const failures: string[] = [];
  if (vulnQ.isError) failures.push("vulnerability");
  if (vrQ.isError) failures.push("vr");
  if (malQ.isError) failures.push("malware");

  const aggregateLoading = vulnQ.isLoading && vrQ.isLoading && malQ.isLoading;

  if (aggregateLoading) {
    return (
      <Card className="min-h-0 flex-1 gap-1 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 shrink-0 text-xs uppercase tracking-[0.12em] text-muted-foreground">recent findings</div>
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">loading...</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </Card>
    );
  }

  return (
    <Card className="min-h-0 flex-1 gap-1 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="mb-1 shrink-0 text-xs uppercase tracking-[0.12em] text-muted-foreground">recent findings</div>
      {top.length === 0 ? (
        <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
          <EmptyHeader className="max-w-none items-start">
            <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">
              {failures.length === 3 ? "findings unavailable" : failures.length > 0 ? "no findings loaded" : "no findings"}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        top.map((row, idx) => (
          <Button
            key={`${row.module}:${row.id}:${idx}`}
            type="button"
            variant="ghost"
            className="h-auto w-full shrink-0 flex-col items-stretch justify-start gap-1 whitespace-normal rounded-md p-1.5 text-left font-mono text-[13px] font-normal"
            onClick={() =>
              props.onOpenPage(row.module, "findings", `${row.module} · findings`)
            }
          >
            <span className="flex min-w-0 items-start gap-2">
              <span className="min-w-0 flex-1 whitespace-normal leading-snug [overflow-wrap:anywhere]">{row.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtWhen(row.ts)}</span>
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <Badge
                variant="outline"
                className={`min-w-11 justify-center font-mono text-[11px] font-normal uppercase ${toneFor(row.severity)}`}
              >
                {row.severity}
              </Badge>
              <span className="uppercase">{row.module}</span>
              {row.context ? (
                <span className="min-w-0 flex-[1_1_140px] whitespace-normal [overflow-wrap:anywhere]">{row.context}</span>
              ) : null}
            </span>
          </Button>
        ))
      )}
      {failures.length > 0 ? (
        <Alert variant="destructive" className="mt-1 border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">{`load failed: ${failures.join(", ")}`}</AlertDescription>
        </Alert>
      ) : null}
    </Card>
  );
}
