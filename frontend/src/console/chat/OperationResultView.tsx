import { useState, type JSX } from "react";
import { Download, ExternalLink } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { API_BASE } from "../../api/client";
import type {
  OperationActionStatus,
  OperationError,
  OperationResult,
  OperationResultStatus,
  OperationRisk,
} from "../../api/operations";
import StructuredValue from "../pages/StructuredValue";
import {
  downloadOperationArtifact,
  type BrowserOperationResult,
  type OperationArtifact,
} from "./operationDelivery";

const STATUS_LABELS: Record<OperationResultStatus | OperationActionStatus | "expired", string> = {
  ready: "ready",
  requires_ui: "browser delivery required",
  completed: "success",
  accepted: "accepted",
  awaiting_confirmation: "confirmation required",
  pending: "pending",
  queued: "queued",
  running: "running",
  pending_approval: "pending approval",
  failed: "failure",
  denied: "denied",
  cancelled: "cancelled",
  conflict: "conflict",
  unknown: "unknown",
  expired: "expired",
};

export function OperationStatusBadge({ status }: {
  status: OperationResultStatus | OperationActionStatus | "expired";
}): JSX.Element {
  const variant = status === "failed" || status === "denied" ? "destructive"
    : status === "cancelled" || status === "unknown" ? "secondary" : "outline";
  const className = status === "completed" ? "border-chart-3/50 text-chart-3"
    : status === "accepted" || status === "ready" ? "border-chart-2/50 text-chart-2"
      : status === "conflict" || status === "expired" ? "border-chart-4/50 text-chart-4"
        : status === "cancelled" || status === "unknown" ? undefined : "border-primary/50 text-primary";
  return <Badge variant={variant} className={className}>{STATUS_LABELS[status]}</Badge>;
}

export function OperationRiskBadge({ risk }: { risk: OperationRisk }): JSX.Element {
  const variant = risk === "destructive" ? "destructive" : "outline";
  const className = risk === "read" ? "border-chart-2/50 text-chart-2"
    : risk === "write" ? "border-chart-3/50 text-chart-3"
      : risk === "external" || risk === "sensitive" ? "border-chart-4/50 text-chart-4" : undefined;
  return <Badge variant={variant} className={className}>{risk}</Badge>;
}

export function OperationErrorView({ error }: { error: OperationError }): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTitle>{error.kind}: {error.message}</AlertTitle>
      <AlertDescription>
        <div className="text-xs uppercase">{error.retryable ? "retryable" : "not retryable"}</div>
        {error.details !== undefined && error.details !== null ? (
          <div className="mt-2 min-w-0 overflow-auto text-card-foreground">
            <StructuredValue value={error.details} />
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function artifactIsLocal(url: string): boolean {
  if (url.startsWith("/")) return !url.startsWith("//") && !url.includes("\\");
  try {
    return new URL(url).origin === API_BASE;
  } catch {
    return false;
  }
}

function externalArtifactHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function ArtifactRow({ artifact }: { artifact: OperationArtifact }): JSX.Element {
  const [outcome, setOutcome] = useState<BrowserOperationResult | null>(null);
  const [downloading, setDownloading] = useState(false);
  const label = artifact.label ?? artifact.artifact_id ?? "operation artifact";
  const url = artifact.url;
  const externalHref = url ? externalArtifactHref(url) : null;
  const exportCreated = artifact.kind === "icuhub_operation_export";
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-border/60 py-2 last:border-0">
      <span>{label}</span>
      {artifact.media_type ? <Badge variant="outline">{artifact.media_type}</Badge> : null}
      {artifact.size_bytes !== undefined ? <span className="text-xs text-muted-foreground">{artifact.size_bytes} bytes</span> : null}
      {exportCreated ? <Badge variant="secondary">export created</Badge> : url && artifactIsLocal(url) ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={downloading}
          onClick={() => {
            setDownloading(true);
            setOutcome(null);
            void downloadOperationArtifact(artifact).then((result) => {
              setOutcome(result);
              setDownloading(false);
            });
          }}
        >
          <Download aria-hidden="true" />
          {downloading ? "downloading…" : "download"}
        </Button>
      ) : externalHref ? (
        <Button
          variant="link"
          size="xs"
          render={<a href={externalHref} target="_blank" rel="noreferrer" />}
        >
          <ExternalLink aria-hidden="true" />
          open artifact
        </Button>
      ) : url ? (
        <span className="text-xs text-muted-foreground">unsupported artifact link</span>
      ) : null}
      {outcome?.error ? <OperationErrorView error={outcome.error} /> : null}
      {outcome?.status === "completed" ? <span role="status">download ready{outcome.filename ? `: ${outcome.filename}` : ""}</span> : null}
    </li>
  );
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function scalarText(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : null;
}

interface OperationResultHandles {
  ids: Array<[string, string | number]>;
  artifacts: OperationArtifact[];
  coverage: Record<string, unknown> | null;
  queryPlan: Record<string, unknown> | null;
  snapshotId: string | null;
  expiresAt: string | null;
  page: Record<string, unknown> | null;
  continuation: unknown;
  remaining: unknown;
}

function resultHandles(data: unknown): OperationResultHandles {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ids: [], artifacts: [], coverage: null, queryPlan: null, snapshotId: null, expiresAt: null, page: null, continuation: null, remaining: data };
  }
  const object = data as Record<string, unknown>;
  const remaining = { ...object };
  const ids: Array<[string, string | number]> = [];
  for (const key of ["task_id", "run_id", "workflow_id"] as const) {
    const value = object[key];
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
      ids.push([key, value]);
      delete remaining[key];
    }
  }
  const rawArtifacts = object.artifacts;
  const artifacts = Array.isArray(rawArtifacts)
    ? rawArtifacts.filter((item): item is OperationArtifact => Boolean(item && typeof item === "object" && !Array.isArray(item)))
    : [];
  if (Array.isArray(rawArtifacts)) {
    const invalidArtifacts = rawArtifacts.filter((item) => !item || typeof item !== "object" || Array.isArray(item));
    if (invalidArtifacts.length > 0) remaining.artifacts = invalidArtifacts;
    else delete remaining.artifacts;
  }
  const nestedResult = recordValue(object.result);
  const metadata = nestedResult ?? object;
  const nestedRemaining = nestedResult ? { ...nestedResult } : null;
  const metadataRemaining = nestedRemaining ?? remaining;
  const coverage = recordValue(metadata.coverage);
  const queryPlan = recordValue(metadata.query_plan);
  const page = recordValue(metadata.page);
  const snapshotId = typeof metadata.snapshot_id === "string" ? metadata.snapshot_id : null;
  const expiresAt = typeof metadata.expires_at === "string" ? metadata.expires_at : null;
  const continuation = metadata.continuation ?? null;
  if (coverage) delete metadataRemaining.coverage;
  if (queryPlan) delete metadataRemaining.query_plan;
  if (page) delete metadataRemaining.page;
  if (snapshotId) delete metadataRemaining.snapshot_id;
  if (expiresAt) delete metadataRemaining.expires_at;
  if (metadata.continuation !== undefined) delete metadataRemaining.continuation;
  if (nestedRemaining) {
    if (Object.keys(nestedRemaining).length > 0) remaining.result = nestedRemaining;
    else delete remaining.result;
  }
  return {
    ids,
    artifacts,
    coverage,
    queryPlan,
    snapshotId,
    expiresAt,
    page,
    continuation,
    remaining: Object.keys(remaining).length > 0 ? remaining : null,
  };
}

function ResultCompleteness({ completeness }: { completeness: NonNullable<OperationResult["completeness"]> }): JSX.Element {
  return (
    <section aria-label="Result completeness" className="rounded-md border border-border/60 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <strong>Completeness</strong>
        <Badge variant={completeness.complete ? "secondary" : "outline"}>{completeness.complete ? "complete" : "incomplete"}</Badge>
        {completeness.truncated ? <Badge variant="outline">truncated</Badge> : null}
      </div>
      {completeness.reason ? <p className="mt-1 text-muted-foreground">{completeness.reason}</p> : null}
      {completeness.sha256 ? <code className="mt-1 block break-all text-muted-foreground">SHA-256 {completeness.sha256}</code> : null}
      {completeness.continuation ? (
        <div className="mt-2 overflow-auto"><span className="font-medium">Continuation</span><StructuredValue value={completeness.continuation} /></div>
      ) : null}
    </section>
  );
}

function ForcepointMetadata({ handles }: { handles: OperationResultHandles }): JSX.Element | null {
  if (!handles.coverage && !handles.queryPlan && !handles.snapshotId && !handles.expiresAt && !handles.page && handles.continuation === null) return null;
  const coverage = handles.coverage;
  const queryPlan = handles.queryPlan;
  const windowStart = scalarText(queryPlan?.effective_start);
  const windowEnd = scalarText(queryPlan?.effective_end);
  const coverageFields = ["vendor_calls", "vendor_returned", "records", "unplaceable_records", "invalid_records", "time_field", "manager_timezone", "derived_by"] as const;
  return (
    <section aria-label="Forcepoint result metadata" className="rounded-md border border-border/60 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <strong>Forcepoint result</strong>
        {coverage ? <Badge variant={coverage.complete === true ? "secondary" : "outline"}>{coverage.complete === true ? "complete coverage" : "incomplete coverage"}</Badge> : null}
      </div>
      {queryPlan && (windowStart !== null || windowEnd !== null) ? (
        <p className="mt-1">Resolved window: {windowStart ?? "unknown"} – {windowEnd ?? "unknown"}{queryPlan.manager_timezone ? ` · ${String(queryPlan.manager_timezone)}` : ""}</p>
      ) : null}
      {coverage ? (
        <dl className="mt-1 grid gap-1 sm:grid-cols-2">
          {coverageFields.map((key) => scalarText(coverage[key]) === null ? null : (
            <div key={key} className="flex gap-2"><dt className="text-muted-foreground">{key.replaceAll("_", " ")}</dt><dd>{scalarText(coverage[key])}</dd></div>
          ))}
        </dl>
      ) : null}
      {coverage?.reason ? <p className="mt-1 text-muted-foreground">{String(coverage.reason)}</p> : null}
      {queryPlan ? (
        <details className="mt-2 overflow-auto">
          <summary className="cursor-pointer font-medium">Full query plan</summary>
          <StructuredValue value={queryPlan} />
        </details>
      ) : null}
      {coverage ? (
        <details className="mt-2 overflow-auto">
          <summary className="cursor-pointer font-medium">Full coverage metadata</summary>
          <StructuredValue value={coverage} />
        </details>
      ) : null}
      {handles.snapshotId ? <p className="mt-1">Snapshot <code className="break-all">{handles.snapshotId}</code></p> : null}
      {handles.expiresAt ? <p className="mt-1 text-muted-foreground">Snapshot expires {handles.expiresAt}</p> : null}
      {handles.page ? (
        <>
          <p className="mt-1">Page offset {scalarText(handles.page.offset) ?? "unknown"} · limit {scalarText(handles.page.limit) ?? "unknown"} · total {scalarText(handles.page.total) ?? "unknown"} · next {scalarText(handles.page.next_offset) ?? "none"}</p>
          <details className="mt-2 overflow-auto">
            <summary className="cursor-pointer font-medium">Full page metadata</summary>
            <StructuredValue value={handles.page} />
          </details>
        </>
      ) : null}
      {handles.continuation !== null ? (
        <div className="mt-2 overflow-auto"><span className="font-medium">Next-page continuation</span><StructuredValue value={handles.continuation} /></div>
      ) : null}
    </section>
  );
}

export default function OperationResultView({ result, error }: {
  result: OperationResult | BrowserOperationResult | null;
  error?: OperationError | null;
}): JSX.Element | null {
  if (!result && !error) return null;
  const resolvedError = error ?? result?.error ?? null;
  const handles = resultHandles(result?.data);
  return (
    <Card role="region" aria-label="Operation result" size="sm" className="w-full min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3">
        {result ? <div><OperationStatusBadge status={result.status} /></div> : null}
        {resolvedError ? <OperationErrorView error={resolvedError} /> : null}
        {result?.completeness ? <ResultCompleteness completeness={result.completeness} /> : null}
        <ForcepointMetadata handles={handles} />
        {handles.ids.length > 0 ? (
          <dl className="grid gap-1">
            {handles.ids.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
                <dt className="capitalize text-muted-foreground">{key.replaceAll("_", " ")}</dt>
                <dd className="min-w-0 break-words"><code>{String(value)}</code></dd>
              </div>
            ))}
          </dl>
        ) : null}
        {handles.artifacts.length > 0 ? (
          <section aria-label="Operation artifacts">
            <h3 className="text-xs font-medium uppercase text-muted-foreground">artifacts</h3>
            <ul className="mt-1 grid gap-1">
              {handles.artifacts.map((artifact, index) => <ArtifactRow key={artifact.artifact_id ?? `${index}`} artifact={artifact} />)}
            </ul>
          </section>
        ) : null}
        {handles.remaining !== null && handles.remaining !== undefined ? (
          <div className="min-w-0 overflow-auto"><StructuredValue value={handles.remaining} /></div>
        ) : null}
      </CardContent>
    </Card>
  );
}
