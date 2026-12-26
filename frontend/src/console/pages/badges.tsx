import type { ReactNode } from "react";

import { css } from "../css";

/**
 * Shared status / severity badge rendering for DataPage columns and bespoke
 * pages. One color + label map so the whole console reads state the same way:
 * green for healthy, amber for attention, red for bad, muted for neutral.
 * Never derive "high"/"medium" severity from unrelated fields (see XRay's
 * fabricated-severity fix); these maps only label what the row actually says.
 */

type Tone = "ok" | "live" | "warn" | "err" | "muted" | "info";

const TONE_COLOR: Record<Tone, string> = {
  ok: "var(--status-ok)", // mint -- terminal success (completed / done / succeeded)
  live: "var(--accent)", // hot pink -- actively running; the live state, must stand apart from settled `ok`
  warn: "var(--status-warn, #e6b84c)",
  err: "var(--status-err, #d64545)",
  muted: "var(--text-faint)",
  info: "var(--status-info)", // lavender -- pre-run / neutral (created / queued / waiting)
};

const STATUS_TONE: Record<string, Tone> = {
  // live states -- distinct from settled `ok` so a running row never reads as done
  running: "live",
  active: "live",
  created: "info",
  queued: "info",
  waiting: "info",
  paused: "warn",
  stalled: "warn",
  // terminal states
  completed: "ok",
  done: "ok",
  success: "ok",
  succeeded: "ok",
  failed: "err",
  error: "err",
  crashed: "err",
  canceled: "muted",
  cancelled: "muted",
  revoked: "muted",
  archived: "muted",
  disabled: "muted",
  inactive: "muted",
  abandoned: "muted",
  rejected: "err",
  // default
  pending: "warn",
};

const SEVERITY_TONE: Record<string, Tone> = {
  critical: "err",
  high: "err",
  medium: "warn",
  moderate: "warn",
  low: "info",
  none: "muted",
  unknown: "muted",
};

function toneFor(map: Record<string, Tone>, raw: unknown): Tone {
  const key = String(raw ?? "").trim().toLowerCase();
  return map[key] ?? "muted";
}

function badgeText(raw: unknown): string {
  const text = String(raw ?? "").trim().replace(/[_.]+/g, " ").replace(/\s+/g, " ");
  if (!text) return "Unknown";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function SemanticBadge({ value, tone, kind }: { value: unknown; tone: Tone; kind: "Status" | "Severity" | "Workflow status" }): ReactNode {
  const label = badgeText(value);
  const color = TONE_COLOR[tone];
  const icon = kind === "Severity" ? "\u25c6" : kind === "Workflow status" ? "\u25a0" : "\u25cf";
  return (
    <span
      aria-label={`${kind}: ${label}`}
      data-badge-kind={kind === "Severity" ? "severity" : kind === "Status" ? "status" : "workflow"}
      style={css(`display:inline-flex;align-items:center;gap:6px;width:max-content;padding:2px 8px;border:1px solid ${color}55;border-radius:2px;font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:${color};background:color-mix(in srgb,${color} 8%,transparent);white-space:nowrap;overflow-wrap:normal;word-break:normal;`)}
    >
      <span aria-hidden="true" style={css(`font-size:var(--text-meta,12px);color:${color};flex:0 0 auto;`)}>{icon}</span>
      <span>{label}</span>
    </span>
  );
}

export function StatusBadge({ value, tone }: { value: unknown; tone?: Tone }): ReactNode {
  return <SemanticBadge value={value} tone={tone ?? toneFor(STATUS_TONE, value)} kind="Status" />;
}

export function SeverityBadge({ value }: { value: unknown }): ReactNode {
  return <SemanticBadge value={value} tone={toneFor(SEVERITY_TONE, value)} kind="Severity" />;
}

/** Tone map for the platform finding-workflow lifecycle. Base states
 * (unprefixed) match the FindingWorkflowRecord defaults; module-prefixed
 * states (vr.* / malware.* / forensics.*) are picked so a triage badge reads
 * intuitively next to a base badge. Any unlisted state falls through to
 * "muted" so a newly-registered module doesn't crash the badge. */
const WORKFLOW_TONE: Record<string, Tone> = {
  // base -- shared across every module
  "new": "info",
  investigating: "live",
  mitigated: "warn",
  verified: "ok",
  closed: "muted",
  // vr module extensions
  "vr.false_positive": "muted",
  "vr.accepted_risk": "warn",
  // malware module extensions
  "malware.benign_confirmed": "ok",
  "malware.quarantined": "warn",
  // forensics module extensions
  "forensics.contained": "warn",
  "forensics.eradicated": "info",
  "forensics.recovered": "ok",
};

/** Render a finding's workflow state. Falls through to a muted badge for any
 * unrecognized value (module registered after this bundle shipped) so the
 * state text always renders instead of vanishing. */
export function WorkflowStateBadge({ value }: { value: unknown }): ReactNode {
  return <SemanticBadge value={value} tone={toneFor(WORKFLOW_TONE, value)} kind="Workflow status" />;
}

/** Left-edge ribbon color for a row, keyed on its status string. Returns a CSS
 * color for a KNOWN status (same tone map as the badge, so the rail and the
 * badge always agree) and null for empty/unrecognized values so rows without a
 * real status get no ribbon rather than a misleading muted bar. */
export function statusRailColor(value: unknown): string | null {
  const key = String(value ?? "").trim().toLowerCase();
  if (!key) return null;
  const tone = STATUS_TONE[key];
  return tone ? TONE_COLOR[tone] : null;
}

/** Semantic cell renderers for PageColumn. Register a column `kind` to get the
 * shared treatment (status/severity/timestamp/cost) instead of raw text. */
export type ColumnKind = "status" | "severity" | "time" | "cost";

export function semanticCell(kind: ColumnKind, value: unknown): ReactNode {
  if (value === null || value === undefined) return "\u2014";
  switch (kind) {
    case "status":
      return <StatusBadge value={value} />;
    case "severity":
      return <SeverityBadge value={value} />;
    case "time": {
      if (typeof value === "number") {
        const d = new Date(value * 1000);
        return Number.isNaN(d.getTime()) ? String(value) : d.toISOString().slice(0, 19).replace("T", " ");
      }
      if (typeof value === "string") {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? value : d.toISOString().slice(0, 19).replace("T", " ");
      }
      return String(value);
    }
    case "cost": {
      const n = typeof value === "number" ? value : Number(value);
      if (Number.isNaN(n)) return String(value);
      return `$${n.toFixed(4)}`;
    }
    default:
      return String(value);
  }
}
