import { useState, type JSX } from "react";

import { API_BASE } from "../../api/client";
import type { OperationActionStatus, OperationError, OperationResult, OperationResultStatus } from "../../api/operations";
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
  const tone = status === "completed" ? "ok"
    : status === "accepted" || status === "ready" ? "info"
      : status === "failed" || status === "denied" ? "err"
        : status === "conflict" || status === "expired" ? "warn"
          : status === "cancelled" || status === "unknown" ? "mut" : "pending";
  return <span className={`operation-status operation-status--${tone}`}>{STATUS_LABELS[status]}</span>;
}

export function OperationErrorView({ error }: { error: OperationError }): JSX.Element {
  return (
    <div className="operation-error" role="alert">
      <div className="operation-error__title">{error.kind}: {error.message}</div>
      <div className="operation-error__meta">{error.retryable ? "retryable" : "not retryable"}</div>
      {error.details !== undefined && error.details !== null ? <StructuredValue value={error.details} /> : null}
    </div>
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
    <li className="operation-artifact">
      <span>{label}</span>
      {artifact.media_type ? <span className="operation-artifact__meta">{artifact.media_type}</span> : null}
      {artifact.size_bytes !== undefined ? <span className="operation-artifact__meta">{artifact.size_bytes} bytes</span> : null}
      {url && artifactIsLocal(url) ? (
        <button
          type="button"
          className="operation-link-button"
          disabled={downloading}
          onClick={() => {
            setDownloading(true);
            setOutcome(null);
            void downloadOperationArtifact(artifact).then((result) => {
              setOutcome(result);
              setDownloading(false);
            });
          }}
        >{downloading ? "downloading…" : "download"}</button>
      ) : externalHref ? (
        <a href={externalHref} target="_blank" rel="noreferrer">open artifact</a>
      ) : url ? (
        <span className="operation-artifact__meta">unsupported artifact link</span>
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
    <section className="operation-result" aria-label="Operation result">
      {result ? <div className="operation-result__status"><OperationStatusBadge status={result.status} /></div> : null}
      {resolvedError ? <OperationErrorView error={resolvedError} /> : null}
      {handles.ids.length > 0 ? (
        <dl className="operation-handles">
          {handles.ids.map(([key, value]) => <div key={key}><dt>{key.replaceAll("_", " ")}</dt><dd><code>{String(value)}</code></dd></div>)}
        </dl>
      ) : null}
      {handles.artifacts.length > 0 ? (
        <div className="operation-artifacts">
          <h3>artifacts</h3>
          <ul>{handles.artifacts.map((artifact, index) => <ArtifactRow key={artifact.artifact_id ?? `${index}`} artifact={artifact} />)}</ul>
        </div>
      ) : null}
      {handles.remaining !== null && handles.remaining !== undefined ? (
        <div className="operation-result__data"><StructuredValue value={handles.remaining} /></div>
      ) : null}
    </section>
  );
}
