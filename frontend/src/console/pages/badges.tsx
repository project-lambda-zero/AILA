import type { ReactNode } from "react";
import { Check, Info, Minus, Play, TriangleAlert, X, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatApiDate, parseApiDate } from "../../api/dates";

/**
 * Shared status / severity badge rendering for DataPage columns and bespoke
 * pages. One color + label map so the whole console reads state the same way:
 * green for healthy, amber for attention, red for bad, muted for neutral.
 * Never derive "high"/"medium" severity from unrelated fields (see XRay's
 * fabricated-severity fix); these maps only label what the row actually says.
 */

type Tone = "ok" | "live" | "warn" | "err" | "muted" | "info";

const TONE_COLOR: Record<Tone, string> = {
  ok: "var(--status-ok)",
  live: "var(--status-info)",
  warn: "var(--status-warn)",
  err: "var(--status-err)",
  muted: "var(--text-faint)",
  info: "var(--status-info)",
};

const TONE_ICON: Record<Tone, LucideIcon> = {
  ok: Check,
  live: Play,
  warn: TriangleAlert,
  err: X,
  muted: Minus,
  info: Info,
};

const TONE_BADGE_CLASS: Record<Tone, string> = {
  ok: "border-[var(--status-ok)] text-[var(--status-ok)]",
  live: "border-[var(--status-info)] text-[var(--status-info)]",
  warn: "border-[var(--status-warn)] text-[var(--status-warn)]",
  err: "border-destructive text-destructive",
  muted: "border-border text-muted-foreground",
  info: "border-[var(--status-info)] text-[var(--status-info)]",
};

const STATUS_TONE: Record<string, Tone> = {
  // live states -- distinct from settled `ok` so a running row never reads as done
  running: "live",
  active: "muted",
  created: "info",
  queued: "info",
  waiting: "info",
  // A deliberate hold is neutral; an unhealthy stall needs attention.
  paused: "info",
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

export const SEVERITY_CONTRACT = [
  { key: "critical", label: "Critical", tone: "err", icon: "◆" },
  { key: "high", label: "High", tone: "err", icon: "◆" },
  { key: "medium", label: "Medium", tone: "warn", icon: "◆" },
  { key: "low", label: "Low", tone: "info", icon: "◆" },
] as const satisfies readonly { key: string; label: string; tone: Tone; icon: string }[];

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
    <Badge
      variant="outline"
      data-badge-kind={kind === "Severity" ? "severity" : kind === "Status" ? "status" : "workflow"}
      className="h-auto gap-1.5 rounded-sm px-2 py-0.5 font-sans text-sm font-normal"
      style={{
        borderColor: `${color}55`,
        color,
        background: `color-mix(in srgb, ${color} 8%, transparent)`,
      }}
    >
      <span aria-hidden="true" className="shrink-0 text-xs">{icon}</span>
      <span className="sr-only">{kind}: </span>
      <span>{label}</span>
    </Badge>
  );
}

export function StatusBadge({ value, tone, label }: { value: unknown; tone?: Tone; label?: string }): ReactNode {
  const resolvedTone = tone ?? toneFor(STATUS_TONE, value);
  const Icon = TONE_ICON[resolvedTone];
  return (
    <Badge variant="outline" className={cn("type-code", TONE_BADGE_CLASS[resolvedTone])}>
      <Icon aria-hidden="true" />
      {label ?? String(value ?? "")}
    </Badge>
  );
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
export type ColumnKind = "status" | "severity" | "time" | "cost" | "boolean" | "identifier";

export function formatTimestamp(value: number | string): string {
  return formatApiDate(value, "timestamp");
}

export function DateTime({ value, className }: { value: number | string; className?: string }): ReactNode {
  const date = parseApiDate(value);
  if (!date) return <span className={className} title={String(value)}>{String(value)}</span>;
  return (
    <time className={className} dateTime={date.toISOString()} title={formatTimestamp(value)}>
      {formatTimestamp(value)}
    </time>
  );
}

export function RelativeTime({ value, now = Date.now(), className }: {
  value: number | string;
  now?: number;
  className?: string;
}): ReactNode {
  const date = parseApiDate(value);
  if (!date) return <span className={className} title={String(value)}>{String(value)}</span>;
  const seconds = Math.max(0, Math.floor((now - date.getTime()) / 1000));
  let label: string;
  if (seconds < 60) label = `${seconds}s`;
  else if (seconds < 3600) label = `${Math.floor(seconds / 60)}m`;
  else if (seconds < 86400) label = `${Math.floor(seconds / 3600)}h`;
  else if (seconds < 30 * 86400) label = `${Math.floor(seconds / 86400)}d`;
  else label = formatTimestamp(value);
  return (
    <time className={className} dateTime={date.toISOString()} title={formatTimestamp(value)}>
      {label}
    </time>
  );
}

export function humanizeAction(value: unknown): string {
  return String(value ?? "").trim().replace(/_/g, " ");
}

export function displayAuditActor(row: Record<string, unknown>): string {
  const username = String(row["user_name"] ?? "").trim();
  if (username) return username;
  const actorId = String(row["user_id"] ?? "").trim();
  return actorId === "system" || actorId === "__system__" ? "System" : "Unknown actor";
}

export function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined) return "Unpriced";
  if (!Number.isFinite(value)) return "Unknown";
  if (value === 0) return "$0";
  const absolute = Math.abs(value);
  if (absolute < 0.000001) return `${value < 0 ? "-" : ""}$${absolute.toExponential(2)}`;
  const maximumFractionDigits = absolute >= 1
    ? 2
    : Math.min(8, Math.max(4, Math.ceil(-Math.log10(absolute)) + 3));
  const magnitude = (absolute + Number.EPSILON * absolute).toFixed(maximumFractionDigits);
  return `${value < 0 ? "-" : ""}$${absolute >= 1 ? magnitude : magnitude.replace(/\.?0+$/, "")}`;
}

export function semanticCell(kind: ColumnKind, value: unknown): ReactNode {
  const missing = value === null || value === undefined || (typeof value === "string" && value.trim() === "");
  if (kind === "cost" && missing) return "Unpriced";
  if (missing) return "\u2014";
  switch (kind) {
    case "status":
      return <StatusBadge value={value} />;
    case "severity":
      return <SeverityBadge value={value} />;
    case "time":
      return typeof value === "number" || typeof value === "string" ? <DateTime value={value} /> : String(value);
    case "cost": {
      const n = typeof value === "number" ? value : Number(value);
      return formatCost(n);
    }
    case "boolean":
      return value === true || value === 1 || String(value).toLowerCase() === "true" ? "Yes" : "No";
    case "identifier": {
      const text = String(value);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return text;
      return <span className="break-all font-mono [overflow-wrap:anywhere]">{text}</span>;
    }
    default:
      return String(value);
  }
}
