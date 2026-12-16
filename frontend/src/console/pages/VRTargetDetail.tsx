/**
 * VRTargetDetail -- target-first detail body for the `vr:targets` DataPage.
 *
 * Selecting a target row answers three operator questions: what is this
 * target, what happened to its analysis, and (when it failed) why + what to
 * do. The DataPage `sel` row is a snapshot that is never re-synced after the
 * list refetches, so this component fetches a live copy from
 * `GET /vr/targets/{id}` (a superset of `VRTargetSummary`) seeded by the row,
 * and every action invalidates that copy plus the parent list so the pane
 * reflects a re-enqueue without a manual reselect.
 *
 * The native overview reproduces the reference composition with ordinary DOM
 * controls and real target, stage, and investigation data. Operational panels
 * stay mounted but are disclosed on demand from the target title. Domain
 * selection reveals the existing target-investigation navigation;
 * investigation rows launch the corresponding X-Ray section through the same
 * callback.
 *
 * Operational sections are independently collapsible panels: each native
 * button header carries `aria-expanded` and `aria-controls` pointing at its
 * region panel id (`aria-labelledby` back), keyboard-operable.
 *
 * Stage rows are limited to the stages
 * that apply to the target's kind, mirroring the backend
 * `_applicable_stages_for` split so structural no-op stages never render.
 */
import type { JSX, ReactNode } from "react";
import { useMemo, useState } from "react";
import { Button, InlineLoading, InlineNotification } from "@carbon/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { apiErrDetail, asRecord, readStr } from "../../api/parse";
import { parseTargetDetail, type StageInfo, type TargetDetail } from "../../api/targetDetail";
import type { Investigation } from "../../api/types";
import { css } from "../css";
import { StatusBadge } from "./badges";
import StructuredValue from "./StructuredValue";
import SastAuditResults from "./SastAuditResults";
import TargetInvestigations from "./TargetInvestigations";
import "./VRTargetDetail.css";


// The stages a target's kind actually runs. Mirrors the backend
// `_applicable_stages_for` (target_analysis.py): android_apk runs the APK
// pipeline, every other kind runs the legacy ingestion pipeline. The
// inapplicable set is pre-marked DONE-skipped on the row, so listing only the
// applicable stages hides those no-ops.
const CORE_STAGES = ["ingestion", "capability_profile", "function_ranking"];
const APK_STAGES = ["apk_decode", "jadx_decompile", "react_native_extract", "index_decompiled", "static_summary"];

const RESULT_DOMAINS = [
  { id: "hypotheses", label: "Hypotheses", section: "records" },
  { id: "evidence", label: "Evidence", section: "records" },
  { id: "variants", label: "Variants", section: "graphs" },
  { id: "validation", label: "Validation", section: "finding" },
  { id: "artifacts", label: "Artifacts", section: "finding" },
  { id: "conversation", label: "Conversation", section: "overview" },
] as const;

type ResultDomainId = (typeof RESULT_DOMAINS)[number]["id"];
type VRXraySection = "overview" | "records" | "graphs" | "oracle" | "finding";

export interface TargetPhaseStep {
  name: string;
  info: StageInfo;
  label: string;
  secondaryLabel: string;
  complete: boolean;
  invalid: boolean;
}

export interface TargetPhaseModel {
  steps: TargetPhaseStep[];
  currentIndex: number;
}

/** Build the phase model only from applicable, persisted stage records. The
 * first unfinished record is current: every preceding step is complete, so
 * choosing a later running record could otherwise invent completion for an
 * earlier pending or failed record. */
export function deriveTargetPhases(
  stageOrder: readonly string[],
  analysisStages: Record<string, StageInfo>,
): TargetPhaseModel {
  const relevant = stageOrder.flatMap((name) => {
    const info = analysisStages[name];
    return info ? [{ name, info }] : [];
  });
  const firstUnfinished = relevant.findIndex(({ info }) => (info.state ?? "").toLowerCase() !== "done");
  const currentIndex = firstUnfinished === -1 ? Math.max(relevant.length - 1, 0) : firstUnfinished;

  return {
    currentIndex,
    steps: relevant.map(({ name, info }, index) => {
      const state = (info.state ?? "").toLowerCase();
      const complete = state === "done";
      const current = index === currentIndex && !complete;
      const label = name.replace(/_/g, " ");
      const secondaryLabel = complete
        ? "completed"
        : state === "failed"
          ? "failed"
          : current
            ? "current"
            : state === "running"
              ? "running"
              : "pending";
      return { name, info, label, secondaryLabel, complete, invalid: state === "failed" };
    }),
  };
}

type NativePhaseTone = "complete" | "active" | "pending" | "failed";
interface NativePhaseValue {
  text: string;
  tone: NativePhaseTone;
}

function stagePhaseValue(steps: readonly TargetPhaseStep[]): NativePhaseValue {
  if (steps.length === 0) return { text: "pending", tone: "pending" };
  if (steps.every((step) => step.complete)) return { text: "✓", tone: "complete" };
  const current = steps.find((step) => step.invalid || !step.complete);
  if (current?.invalid) return { text: "failed", tone: "failed" };
  if (current) return { text: current.secondaryLabel, tone: "active" };
  return { text: "pending", tone: "pending" };
}

function completedInvestigationCount(investigations: readonly Investigation[]): number {
  return investigations.filter((inv) => {
    const status = (inv.status ?? "").toLowerCase();
    return status === "done" || status === "completed" || status === "succeeded";
  }).length;
}

function investigationPhaseValue(investigations: readonly Investigation[]): NativePhaseValue {
  if (investigations.length === 0) return { text: "pending", tone: "pending" };
  const complete = completedInvestigationCount(investigations);
  const failed = investigations.some((inv) => (inv.status ?? "").toLowerCase() === "failed");
  if (complete === investigations.length) return { text: "✓", tone: "complete" };
  return {
    text: `${complete} of ${investigations.length} complete`,
    tone: failed ? "failed" : "active",
  };
}

function latestConversationTimestamp(investigations: readonly Investigation[]): string | null {
  let latest: number | null = null;
  for (const inv of investigations) {
    const value = inv.updated_at ?? inv.created_at ?? inv.started_at ?? null;
    if (!value) continue;
    const time = Date.parse(value);
    if (Number.isNaN(time) || (latest !== null && time <= latest)) continue;
    latest = time;
  }
  if (latest === null) return null;
  const time = new Date(latest).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `Latest ${time}`;
}

const NOT_RECORDED = "Not recorded";

const toolbarCss = css("display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;");
const kvGrid = css("display:grid;grid-template-columns:minmax(120px,160px) 1fr;gap:var(--space-1) var(--space-3);font-size:13px;align-content:start;min-width:0;");
const kvLabel = css("font-size:12px;color:var(--text-faint);letter-spacing:0.04em;word-break:break-word;");
const kvVal = css("font-size:13px;color:var(--text-primary);word-break:break-word;min-width:0;display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");
const sectionBox = css("border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:color-mix(in srgb,var(--surface-card) 84%,transparent);overflow:hidden;");
const sectionBody = css("padding:var(--space-3);display:flex;flex-direction:column;gap:var(--space-3);min-width:0;");
const sectionTitleCss = css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-primary);");
const metaCss = css("font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-faint);");
const stageCardCss = css("border:1px solid var(--border-faint);border-radius:var(--radius-xs);background:var(--surface-sunk);padding:var(--space-2) var(--space-3);display:flex;flex-direction:column;gap:var(--space-1);min-width:0;");
const stageHeadCss = css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");
const errBoxCss = css("margin:0;padding:var(--space-1) var(--space-2);border:1px solid var(--status-err);border-radius:var(--radius-xs);background:color-mix(in srgb,var(--status-err) 8%,transparent);font-family:var(--font-mono);font-size:13px;line-height:1.4;color:var(--status-err);white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;");
const noticeOkCss = css("padding:var(--space-1) var(--space-2);border:1px solid var(--status-ok);border-radius:var(--radius-xs);background:color-mix(in srgb,var(--status-ok) 10%,transparent);color:var(--status-ok);font-size:12px;letter-spacing:0.02em;");
const noticeErrCss = css("padding:var(--space-1) var(--space-2);border:1px solid var(--status-err);border-radius:var(--radius-xs);background:color-mix(in srgb,var(--status-err) 10%,transparent);color:var(--status-err);font-size:12px;letter-spacing:0.02em;word-break:break-word;");
const editBoxCss = css("border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-sunk);padding:var(--space-3);display:flex;flex-direction:column;gap:var(--space-2);");
const editLabelCss = css("display:flex;flex-direction:column;gap:var(--space-1);font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:var(--text-faint);");

/** analysis_state has no entry in the shared status tone map for ready /
 * ingesting; map it here so ready reads success-green and ingesting reads
 * live rather than both collapsing to muted grey. */
function analysisTone(state: string | null): "ok" | "live" | "warn" | "err" | "muted" | "info" {
  switch ((state ?? "").toLowerCase()) {
    case "ready":
      return "ok";
    case "ingesting":
      return "live";
    case "failed":
      return "err";
    case "pending":
      return "info";
    default:
      return "muted";
  }
}

function Section({
  sectionKey,
  title,
  right,
  open,
  onToggle,
  children,
}: {
  sectionKey: string;
  title: string;
  right?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}): JSX.Element {
  const panelId = `vrtd-section-${sectionKey}`;
  const headerId = `${panelId}-header`;
  return (
    <div style={sectionBox}>
      <button
        type="button"
        id={headerId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        style={css(
          `display:flex;align-items:center;gap:var(--space-2);width:100%;min-height:var(--control-h);padding:var(--space-2) var(--space-3);border:0;border-bottom:${open ? "1px solid var(--border)" : "0"};background:var(--surface-chrome);color:var(--text-primary);font-family:var(--font-mono);cursor:pointer;text-align:left;`,
        )}
      >
        <span style={css(`flex:0 0 auto;font-size:12px;color:var(--text-muted);`)}>{open ? "\u25be" : "\u25b8"}</span>
        <span style={sectionTitleCss}>{title}</span>
        <span style={css("flex:1;")} />
        {right}
      </button>
      {open ? (
        <div id={panelId} role="region" aria-labelledby={headerId} style={sectionBody}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function KV({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <span style={{ display: "contents" }}>
      <span style={kvLabel}>{label}</span>
      <span style={kvVal}>{children}</span>
    </span>
  );
}

function DomainInvestigations({
  investigations,
  onOpenXray,
}: {
  investigations: readonly Investigation[];
  onOpenXray: (inv: Investigation) => void;
}): JSX.Element {
  if (investigations.length === 0) {
    return <div className="target-investigations__state">no investigation is running for this target.</div>;
  }
  return (
    <div className="target-investigations">
      <div className="target-investigations__heading">investigations ({investigations.length})</div>
      {investigations.map((inv) => (
        <button
          key={inv.id}
          type="button"
          className="target-investigations__row"
          title={`open x-ray for ${inv.title}`}
          onClick={() => onOpenXray(inv)}
        >
          <StatusBadge value={inv.status} />
          <span className="target-investigations__title">{inv.title}</span>
          <span className="target-investigations__metadata">{inv.kind ?? "Not recorded"}</span>
          {typeof inv.branch_count === "number" ? (
            <span className="target-investigations__branches">{inv.branch_count} br</span>
          ) : null}
          <span className="target-investigations__open">{"▸"}</span>
        </button>
      ))}
    </div>
  );
}

/** Runs `run` only after the operator accepts the native confirm prompt. */
function confirmThen(message: string, run: () => void): void {
  if (window.confirm(message)) run();
}

export interface VRTargetDetailProps {
  /** The selected target row (VRTargetSummary shape) from the list query. */
  row: Record<string, unknown>;
  /** Opens the X-Ray for one investigation, optionally at a focused layout. */
  onOpenXray: (inv: Investigation, section?: VRXraySection) => void;
}

export default function VRTargetDetail({ row, onOpenXray }: VRTargetDetailProps): JSX.Element {
  const id = readStr(row, "id") ?? "";
  const qc = useQueryClient();

  // Live copy: the DataPage snapshot never re-syncs, so poll the single-target
  // endpoint (superset of the summary) to reflect stage/state changes after an
  // action without a reselect.
  const live = useQuery({
    queryKey: ["vr-target-detail", id],
    queryFn: () => apiFetch<unknown>(`/vr/targets/${encodeURIComponent(id)}`),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: 15000,
  });

  const liveRecord = asRecord(live.data);
  const resolvedTargetId = liveRecord ? readStr(liveRecord, "id") : null;
  const entityLoaded = live.isSuccess && id !== "" && resolvedTargetId === id;

  const investigationsQ = useQuery({
    queryKey: ["target-investigations", "/vr/investigations", id],
    queryFn: () => apiFetch<Investigation[]>(`/vr/investigations?target_id=${encodeURIComponent(id)}&limit=100`),
    enabled: entityLoaded,
    retry: false,
    refetchInterval: 15000,
    staleTime: 15000,
  });

  const t = useMemo<TargetDetail>(
    () => parseTargetDetail({ ...row, ...asRecord(live.data) }),
    [row, live.data],
  );

  const kind = (t.kind ?? "").toLowerCase();
  const isApk = kind === "android_apk";
  const isSource = kind === "source_repo";
  const failed = (t.analysis_state ?? "").toLowerCase() === "failed";
  const targetName = t.display_name || t.uploaded_filename || t.id;

  const [open, setOpen] = useState<Record<string, boolean>>({ status: true });
  const toggle = (key: string): void => setOpen((cur) => ({ ...cur, [key]: !cur[key] }));
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [selectedDomainId, setSelectedDomainId] = useState<ResultDomainId | null>(null);
  const selectedDomain = RESULT_DOMAINS.find((domain) => domain.id === selectedDomainId) ?? null;

  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [editing, setEditing] = useState(false);

  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ["vr-target-detail", id] });
    void qc.invalidateQueries({ queryKey: ["datapage"] });
    void qc.invalidateQueries({ queryKey: ["target-investigations"] });
    void qc.invalidateQueries({ queryKey: ["sast-audit"] });
  };

  const act = useMutation({
    mutationFn: (v: { path: string; okText: string }) => apiFetch<unknown>(v.path, { method: "POST" }),
    onSuccess: (_data, v) => {
      setNotice({ kind: "ok", text: v.okText });
      refresh();
    },
    onError: (e) => setNotice({ kind: "err", text: e instanceof Error ? e.message : "request failed" }),
  });

  const del = useMutation({
    mutationFn: () => apiFetch<unknown>(`/vr/targets/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      setDeleted(true);
      void qc.invalidateQueries({ queryKey: ["datapage"] });
    },
    onError: (e) => setNotice({ kind: "err", text: e instanceof Error ? e.message : "delete failed" }),
  });

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<unknown>(`/vr/targets/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: () => {
      setNotice({ kind: "ok", text: "target updated" });
      setEditing(false);
      refresh();
    },
    onError: (e) => setNotice({ kind: "err", text: e instanceof Error ? e.message : "update failed" }),
  });

  const busy = act.isPending || del.isPending || patch.isPending;
  const base = `/vr/targets/${encodeURIComponent(id)}`;

  if (deleted) {
    return (
      <div className="vr-target-detail vr-target-detail--deleted">
        <div style={noticeOkCss}>target deleted &mdash; close this panel with the {"✕"} above.</div>
      </div>
    );
  }

  if (!id) {
    return (
      <div className="vr-target-detail vr-target-detail--unresolved">
        <InlineNotification kind="error" role="alert" lowContrast hideCloseButton title="Target not found" subtitle="No target id was supplied." />
      </div>
    );
  }
  if (live.isPending) {
    return (
      <div className="vr-target-detail vr-target-detail--loading">
        <InlineLoading status="active" description="Loading target…" />
      </div>
    );
  }
  if (live.isError) {
    return (
      <div className="vr-target-detail vr-target-detail--error">
        <InlineNotification
          kind="error"
          role="alert"
          lowContrast
          hideCloseButton
          title="Could not load target"
          subtitle={apiErrDetail(live.error)}
        />
        <Button kind="ghost" size="sm" disabled={live.isFetching} onClick={() => void live.refetch()}>
          Retry target query
        </Button>
      </div>
    );
  }
  if (!entityLoaded) {
    return (
      <div className="vr-target-detail vr-target-detail--unresolved">
        <InlineNotification
          kind="error"
          role="alert"
          lowContrast
          hideCloseButton
          title="Target not found"
          subtitle={`The requested target "${id}" could not be resolved. No target actions are available.`}
        />
        <Button kind="ghost" size="sm" disabled={live.isFetching} onClick={() => void live.refetch()}>
          Retry target query
        </Button>
      </div>
    );
  }
  if (investigationsQ.isPending) {
    return (
      <div className="vr-target-detail vr-target-detail--loading">
        <InlineLoading status="active" description="Loading target investigations…" />
      </div>
    );
  }
  if (investigationsQ.isError) {
    return (
      <div className="vr-target-detail vr-target-detail--error">
        <InlineNotification
          kind="error"
          role="alert"
          lowContrast
          hideCloseButton
          title="Could not load target investigations"
          subtitle={apiErrDetail(investigationsQ.error)}
        />
        <Button kind="ghost" size="sm" disabled={investigationsQ.isFetching} onClick={() => void investigationsQ.refetch()}>
          Retry investigations query
        </Button>
      </div>
    );
  }

  const stageOrder = isApk ? APK_STAGES : CORE_STAGES;
  const phaseModel = deriveTargetPhases(stageOrder, t.analysis_stages);
  const relevantStages = phaseModel.steps;

  const tags = t.tags;
  const secondary = t.secondary_languages;
  const apkOverview = t.apk_overview;
  const descriptor = t.descriptor;
  const investigations = investigationsQ.data ?? [];
  const primaryInvestigation = investigations[0] ?? null;
  const discoveryStageName = isApk ? "apk_decode" : "ingestion";
  const discoveryPhase = stagePhaseValue(relevantStages.filter((step) => step.name === discoveryStageName));
  const analysisPhase = stagePhaseValue(relevantStages.filter((step) => step.name !== discoveryStageName));
  const variantInvestigations = investigations.filter((inv) =>
    `${inv.kind ?? ""} ${inv.strategy_family ?? ""}`.toLowerCase().includes("variant"),
  );
  const validationInvestigations = investigations.filter((inv) =>
    (inv.kind ?? "").toLowerCase().includes("valid") || inv.verifier_verdict != null,
  );
  const variantPhase = investigationPhaseValue(variantInvestigations);
  const validationPhase = investigationPhaseValue(validationInvestigations);
  const validationCount = validationInvestigations.length > 0
    ? `${completedInvestigationCount(validationInvestigations)} of ${validationInvestigations.length} complete`
    : null;
  const nativePhases = [
    { id: "discovery", label: "Discovery", value: discoveryPhase },
    { id: "analysis", label: "Analysis", value: analysisPhase },
    { id: "variant-hunt", label: "Variant hunt", value: variantPhase },
    { id: "validation", label: "Validation", value: validationPhase },
  ] as const;
  const latestConversation = latestConversationTimestamp(investigations);

  return (
    <div className="vr-target-detail">
      <section className="vr-target-overview" aria-label="Target identity">
        <button
          type="button"
          className="vr-target-overview__title"
          aria-label={targetName}
          aria-expanded={operationsOpen}
          aria-controls="vrtd-operations"
          title="Target operations"
          onClick={() => setOperationsOpen((value) => !value)}
        >
          {targetName}
        </button>
        <button
          type="button"
          className="vr-target-overview__xray"
          disabled={!primaryInvestigation}
          title={primaryInvestigation ? `Open X-Ray for ${primaryInvestigation.title}` : "No investigation is available for this target"}
          onClick={() => {
            if (primaryInvestigation) onOpenXray(primaryInvestigation, "overview");
          }}
        >
          Open X-Ray
        </button>

        <div className="vr-target-phase-strip" aria-label="Target analysis phases">
          {nativePhases.map((phase) => (
            <span
              key={phase.id}
              className={`vr-target-phase vr-target-phase--${phase.id} vr-target-phase--${phase.value.tone}`}
            >
              {phase.label} {phase.value.text}
            </span>
          ))}
        </div>

        <nav className="vr-target-domains" aria-label="Result domains">
          {RESULT_DOMAINS.map((domain) => {
            const selected = selectedDomainId === domain.id;
            const value = selected
              ? "Selected"
              : domain.id === "conversation" && latestConversation
                ? latestConversation
                : domain.id === "validation" && validationCount
                  ? validationCount
                  : "Open";
            const valueClass = domain.id === "conversation" && latestConversation && !selected
              ? "vr-target-domain__count--latest"
              : domain.id === "validation" && validationCount && !selected
                ? "vr-target-domain__count--summary"
                : "";
            return (
              <button
                key={domain.id}
                type="button"
                className="vr-target-domain"
                data-domain={domain.id}
                aria-label={domain.label}
                aria-pressed={selected}
                onClick={() => setSelectedDomainId(domain.id)}
              >
                <span className="vr-target-domain__label">{domain.label}</span>
                <span className={`vr-target-domain__count ${valueClass}`}>{value}</span>
                <span className="vr-target-domain__arrow" aria-hidden="true">→</span>
              </button>
            );
          })}
        </nav>
      </section>

      {selectedDomain ? (
        <section className="vr-target-domain-focus" aria-labelledby="vrtd-selected-domain">
          <div className="vr-target-domain-focus__head">
            <span id="vrtd-selected-domain" style={sectionTitleCss}>{selectedDomain.label}</span>
            <span style={metaCss}>Investigation X-Ray</span>
            <button type="button" className="button-ghost" onClick={() => setSelectedDomainId(null)}>Close</button>
          </div>
          <div style={sectionBody}>
            <DomainInvestigations
              investigations={investigations}
              onOpenXray={(inv) => onOpenXray(inv, selectedDomain.section)}
            />
          </div>
        </section>
      ) : null}

      <section
        id="vrtd-operations"
        className="vr-target-operations"
        aria-label="Target operations"
        hidden={!operationsOpen}
      >
        <div className="vr-target-operations__head">
          <div className="vr-target-operations__identity">
            <strong>{targetName}</strong>
            <span style={metaCss}>
              {t.kind ?? NOT_RECORDED} {"·"} {t.workspace_name ?? NOT_RECORDED} {"·"} {t.id}
            </span>
          </div>
          <StatusBadge value={t.status ?? NOT_RECORDED} />
          <StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />
          <button type="button" className="button-ghost" onClick={() => setOperationsOpen(false)}>
            Close target operations
          </button>
        </div>

      {/* Action toolbar -- every applicable target operation, gated on kind + state. */}
      <div style={toolbarCss}>
        <button type="button" disabled={busy} onClick={() => setEditing((v) => !v)} className="button-ghost">
          {editing ? "cancel edit" : "edit"}
        </button>
        <button
          type="button"
          disabled={busy}
          title="stage-level retry of the analysis pipeline"
          onClick={() =>
            confirmThen(
              "Retry analysis? This resets failed stages to pending and re-enqueues the pipeline; completed stages are kept.",
              () => act.mutate({ path: `${base}/resume-analysis`, okText: "analysis re-enqueued" }),
            )
          }
          className="button-ghost"
        >
          retry analysis
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            confirmThen(
              "Re-analyze this target? This re-runs the backend ingestion pipeline.",
              () => act.mutate({ path: `${base}/analyze`, okText: "re-analysis enqueued" }),
            )
          }
          className="button-ghost"
        >
          re-analyze
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            confirmThen(
              "Re-rank this target? This enqueues a new function-ranking run.",
              () => act.mutate({ path: `${base}/rank`, okText: "ranking enqueued" }),
            )
          }
          className="button-ghost"
        >
          re-rank
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            confirmThen(
              "Refresh the source? This re-runs ingestion for this target; for APK targets it resets the APK analysis stages to pending and rebuilds them.",
              () => act.mutate({ path: `${base}/refresh-source`, okText: "source refresh requested" }),
            )
          }
          className="button-ghost"
        >
          refresh source
        </button>
        {isSource ? (
          <button
            type="button"
            disabled={busy}
            title="Run architecture analysis, all 14 vulnerability skills, then the consolidated report"
            onClick={() => act.mutate({ path: `${base}/sast-audit`, okText: "SAST prepared audit dispatched: 16 skills" })}
            className="button-ghost"
          >
            SAST prepared audit
          </button>
        ) : null}
        {isApk ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                confirmThen(
                  "Run an APK static audit? This creates an audit investigation with one child investigation per static check and queues them for analysis.",
                  () => act.mutate({ path: `${base}/apk-static-audit`, okText: "apk static audit dispatched" }),
                )
              }
              className="button-ghost"
            >
              apk static audit
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                confirmThen(
                  "Run a MASVS audit? This creates an audit investigation with one child investigation per MASVS control and queues them for analysis.",
                  () => act.mutate({ path: `${base}/masvs-audit`, okText: "masvs audit dispatched" }),
                )
              }
              className="button-ghost"
            >
              masvs audit
            </button>
          </>
        ) : null}
        <span style={css("flex:1;")} />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(
                `Delete target "${targetName}"? This permanently deletes the target and dependent non-evidence records. The request is refused if investigations or findings still reference it.`,
              )
            ) {
              del.mutate();
            }
          }}
          className="button-danger"
        >
          delete
        </button>
      </div>

      {notice ? <div style={notice.kind === "ok" ? noticeOkCss : noticeErrCss}>{notice.text}</div> : null}

      {editing ? (
        <EditForm
          t={t}
          pending={patch.isPending}
          onSubmit={(body) => patch.mutate(body)}
          onCancel={() => setEditing(false)}
        />
      ) : null}

      {/* Status & analysis (primary, expanded by default). */}
      <Section
        sectionKey="status"
        title="status & analysis"
        open={open.status ?? true}
        onToggle={() => toggle("status")}
        right={<StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />}
      >
        <div style={kvGrid}>
          <KV label="status">
            <StatusBadge value={t.status ?? NOT_RECORDED} />
          </KV>
          <KV label="analysis state">
            <StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />
          </KV>
          <KV label="analysis started">{t.analysis_started_at ?? NOT_RECORDED}</KV>
          <KV label="analysis completed">{t.analysis_completed_at ?? NOT_RECORDED}</KV>
        </div>

        {t.analysis_state_message ? (
          <pre style={failed ? errBoxCss : css("margin:0;padding:var(--space-1) var(--space-2);border:1px solid var(--border-soft);border-radius:var(--radius-xs);background:var(--surface-sunk);font-family:var(--font-mono);font-size:13px;line-height:1.4;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;")}>
            {t.analysis_state_message}
          </pre>
        ) : null}

        <div style={css("display:flex;flex-direction:column;gap:var(--space-2);")}>
          <div style={metaCss}>stages ({relevantStages.length})</div>
          {relevantStages.length === 0 ? (
            <div style={css("font-size:12px;color:var(--text-faint);")}>no stage records for this target.</div>
          ) : (
            relevantStages.map(({ name, info }) => {
              const stageFailed = (info.state ?? "").toLowerCase() === "failed";
              return (
                <div key={name} style={stageCardCss}>
                  <div style={stageHeadCss}>
                    <span style={css("font-size:12px;letter-spacing:0.06em;color:var(--text-primary);")}>{name.replace(/_/g, " ")}</span>
                    <StatusBadge value={info.state ?? NOT_RECORDED} />
                    {info.attempts !== null ? <span style={metaCss}>{info.attempts} attempt{info.attempts === 1 ? "" : "s"}</span> : null}
                  </div>
                  {info.started_at || info.completed_at ? (
                    <div style={metaCss}>
                      started {info.started_at ?? NOT_RECORDED} {"\u00b7"} completed {info.completed_at ?? NOT_RECORDED}
                    </div>
                  ) : null}
                  {stageFailed && info.error ? <pre style={errBoxCss}>{info.error}</pre> : null}
                </div>
              );
            })
          )}
        </div>
      </Section>

      {/* Details -- kind-specific descriptor + languages + provenance. */}
      <Section sectionKey="details" title="details" open={open.details ?? false} onToggle={() => toggle("details")}>
        <div style={kvGrid}>
          <KV label="kind">{t.kind ?? NOT_RECORDED}</KV>
          <KV label="workspace">{t.workspace_name ?? NOT_RECORDED}</KV>
          <KV label="primary language">{t.primary_language ?? NOT_RECORDED}</KV>
          <KV label="secondary languages">{secondary.length ? secondary.join(", ") : NOT_RECORDED}</KV>
          {t.uploaded_filename ? <KV label="uploaded file">{t.uploaded_filename}</KV> : null}
          {isApk && t.android_package_name ? <KV label="package">{t.android_package_name}</KV> : null}
          <KV label="tags">{tags.length ? tags.join(", ") : NOT_RECORDED}</KV>
          <KV label="created">{t.created_at ?? NOT_RECORDED}</KV>
          <KV label="updated">{t.updated_at ?? NOT_RECORDED}</KV>
        </div>
        <div style={css("display:flex;flex-direction:column;gap:var(--space-1);")}>
          <div style={metaCss}>descriptor</div>
          {descriptor && Object.keys(descriptor).length ? (
            <StructuredValue value={descriptor} />
          ) : (
            <span style={css("font-size:12px;color:var(--text-faint);")}>{NOT_RECORDED}</span>
          )}
        </div>
      </Section>

      {/* APK overview -- android_apk only, absent (no empty card) otherwise. */}
      {isApk && apkOverview && Object.keys(apkOverview).length ? (
        <Section sectionKey="apk" title="apk overview" open={open.apk ?? false} onToggle={() => toggle("apk")}>
          <StructuredValue value={apkOverview} />
        </Section>
      ) : null}

      {isSource ? (
        <Section sectionKey="sast" title="SAST prepared audit · 16 skills" open={open.sast ?? false} onToggle={() => toggle("sast")}>
          <SastAuditResults targetId={id} onOpenXray={onOpenXray} />
        </Section>
      ) : null}

      {/* Investigations scoped to this target. */}
      <Section sectionKey="investigations" title="investigations" open={open.investigations ?? false} onToggle={() => toggle("investigations")}>
        <TargetInvestigations targetId={id} endpoint="/vr/investigations" onOpenXray={onOpenXray} />
      </Section>
      </section>
    </div>
  );
}

function EditForm({
  t,
  pending,
  onSubmit,
  onCancel,
}: {
  t: TargetDetail;
  pending: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
  onCancel: () => void;
}): JSX.Element {
  const [displayName, setDisplayName] = useState(t.display_name ?? "");
  const [primary, setPrimary] = useState(t.primary_language ?? "");
  const [secondary, setSecondary] = useState(t.secondary_languages.join(", "));
  const [status, setStatus] = useState((t.status ?? "active").toLowerCase());
  const [tags, setTags] = useState(t.tags.join(", "));

  const trimmedName = displayName.trim();
  const canSubmit = trimmedName.length > 0 && !pending;

  const submit = (): void => {
    if (!canSubmit) return;
    onSubmit({
      display_name: trimmedName,
      primary_language: primary.trim() || null,
      secondary_languages: secondary.split(",").map((s) => s.trim()).filter(Boolean),
      status,
      tags: tags.split(",").map((s) => s.trim()).filter(Boolean),
    });
  };

  return (
    <div style={editBoxCss}>
      <label style={editLabelCss}>
        display name
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="data-filter-control" />
      </label>
      <label style={editLabelCss}>
        primary language
        <input value={primary} onChange={(e) => setPrimary(e.target.value)} placeholder="auto-detected when blank" className="data-filter-control" />
      </label>
      <label style={editLabelCss}>
        secondary languages (comma-separated)
        <input value={secondary} onChange={(e) => setSecondary(e.target.value)} className="data-filter-control" />
      </label>
      <label style={editLabelCss}>
        status
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="data-filter-control">
          <option value="active">active</option>
          <option value="archived">archived</option>
          <option value="quarantined">quarantined</option>
        </select>
      </label>
      <label style={editLabelCss}>
        tags (comma-separated)
        <input value={tags} onChange={(e) => setTags(e.target.value)} className="data-filter-control" />
      </label>
      <div style={css("display:flex;gap:var(--space-2);align-items:center;")}>
        <button type="button" disabled={!canSubmit} onClick={submit} className="button-primary">
          {pending ? "saving\u2026" : "save"}
        </button>
        <button type="button" disabled={pending} onClick={onCancel} className="button-ghost">
          cancel
        </button>
        {trimmedName.length === 0 ? <span style={css("font-size:12px;color:var(--status-warn);")}>name is required</span> : null}
      </div>
    </div>
  );
}
