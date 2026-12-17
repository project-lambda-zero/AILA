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
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-border/60 py-2 last:border-0">
      <span>{label}</span>
      {artifact.media_type ? <Badge variant="outline">{artifact.media_type}</Badge> : null}
      {artifact.size_bytes !== undefined ? <span className="text-xs text-muted-foreground">{artifact.size_bytes} bytes</span> : null}
      {url && artifactIsLocal(url) ? (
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

function resultHandles(data: unknown): {
  ids: Array<[string, string | number]>;
  artifacts: OperationArtifact[];
  remaining: unknown;
} {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ids: [], artifacts: [], remaining: data };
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
  return {
    ids,
    artifacts,
    remaining: Object.keys(remaining).length > 0 ? remaining : null,
  };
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
