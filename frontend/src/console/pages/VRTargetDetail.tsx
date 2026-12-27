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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";

import { apiFetch } from "../../api/client";
import { apiErrDetail, asRecord, readStr } from "../../api/parse";
import { parseTargetDetail, type StageInfo, type TargetDetail } from "../../api/targetDetail";
import type { Investigation } from "../../api/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "./badges";
import CodeBlock from "./CodeBlock";
import { CopyButton } from "./PromptViewer";
import StructuredValue from "./StructuredValue";
import SastAuditResults from "./SastAuditResults";
import TargetInvestigations, { parseInvestigationRows } from "./TargetInvestigations";
import { VRTargetInvestigationSettings } from "./VRInvestigationSettings";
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

const toolbarCss = "flex flex-wrap items-center gap-2";
const kvGrid = "grid min-w-0 grid-cols-[minmax(120px,160px)_1fr] content-start gap-x-3 gap-y-1 text-[13px]";
const kvLabel = "break-words text-xs tracking-wide text-muted-foreground";
const kvVal = "flex min-w-0 flex-wrap items-center gap-2 break-words text-[13px] text-foreground";
const sectionBox = "overflow-hidden rounded-lg border border-border bg-card text-card-foreground";
const sectionBody = "flex min-w-0 flex-col gap-3 p-3";
const sectionTitleCss = "text-xs uppercase tracking-widest text-foreground";
const metaCss = "text-xs uppercase tracking-wider text-muted-foreground";
const stageCardCss = "flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted/30 px-3 py-2";
const stageHeadCss = "flex flex-wrap items-center gap-2";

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
    <div className={sectionBox}>
      <Button
        type="button"
        variant="ghost"
        id={headerId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className={`h-auto w-full justify-start rounded-none border-b ${open ? "border-border" : "border-transparent"} bg-muted/40 px-3 py-2 text-left font-mono`}
      >
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        <span className={sectionTitleCss}>{title}</span>
        <span className="flex-1" />
        {right}
      </Button>
      {open ? (
        <div id={panelId} role="region" aria-labelledby={headerId} className={sectionBody}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function KV({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <span className="contents">
      <span className={kvLabel}>{label}</span>
      <span className={kvVal}>{children}</span>
    </span>
  );
}

function ErrorEvidence({ label, text }: { label: string; text: string }): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{label}</strong>
        <CopyButton text={text} label={`Copy ${label.toLowerCase()}`} />
      </div>
      <CodeBlock code={text} language="text" />
    </div>
  );
}

function DomainInvestigations({
  investigations,
  onOpenXray,
  onNewInvestigation,
}: {
  investigations: readonly Investigation[];
  onOpenXray: (inv: Investigation) => void;
  onNewInvestigation?: () => void;
}): JSX.Element {
  if (investigations.length === 0) {
    return (
      <Empty className="target-investigations__state gap-2 border-0 p-3">
        <EmptyDescription>No investigations for this target yet. Create one to populate this result domain with evidence-backed records.</EmptyDescription>
        {onNewInvestigation ? <Button type="button" size="sm" onClick={onNewInvestigation}>New investigation</Button> : null}
      </Empty>
    );
  }
  return (
    <div className="target-investigations">
      <div className="target-investigations__heading">investigations ({investigations.length})</div>
      {investigations.map((inv) => (
        <Button
          key={inv.id}
          type="button"
          variant="ghost"
          className="target-investigations__row h-auto w-full justify-start rounded-none"
          title={`open x-ray for ${inv.title}`}
          aria-label={`Open X-Ray for ${inv.title}`}
          onClick={() => onOpenXray(inv)}
        >
          <StatusBadge value={inv.status} />
          <span className="target-investigations__title min-w-0 flex-1 truncate">{inv.title}</span>
          <span className="target-investigations__metadata">{inv.kind ?? "Not recorded"}</span>
          {typeof inv.branch_count === "number" ? (
            <span className="target-investigations__branches">{inv.branch_count} br</span>
          ) : null}
          <span className="target-investigations__open">Open X-Ray</span>
          <ChevronRight aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}

function ConfirmAction({ label, description, disabled, destructive = false, title, onConfirm }: {
  label: string;
  description: string;
  disabled?: boolean;
  destructive?: boolean;
  title?: string;
  onConfirm: () => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button type="button" variant={destructive ? "destructive" : "outline"} size="sm" disabled={disabled} title={title} />}>
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{label}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? "destructive" : "default"} onClick={() => { setOpen(false); onConfirm(); }}>
            Confirm {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface VRTargetDetailProps {
  /** The selected target row (VRTargetSummary shape) from the list query. */
  row: Record<string, unknown>;
  /** Opens the X-Ray for one investigation, optionally at a focused layout. */
  onOpenXray: (inv: Investigation, section?: VRXraySection) => void;
  /** Opens the existing intake flow with this target preselected. */
  onNewInvestigation?: () => void;
}

export default function VRTargetDetail({ row, onOpenXray, onNewInvestigation }: VRTargetDetailProps): JSX.Element {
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
    queryFn: async () => parseInvestigationRows(await apiFetch<unknown>(
      `/vr/investigations?target_id=${encodeURIComponent(id)}&limit=100`,
    )),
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
        <Alert><AlertDescription>target deleted — close this panel with the {"✕"} above.</AlertDescription></Alert>
      </div>
    );
  }

  if (!id) {
    return (
      <div className="vr-target-detail vr-target-detail--unresolved">
        <Alert variant="destructive"><AlertTitle>Target not found</AlertTitle><AlertDescription>No target id was supplied.</AlertDescription></Alert>
      </div>
    );
  }
  if (live.isPending) {
    return (
      <div className="vr-target-detail vr-target-detail--loading flex items-center gap-2 p-4" role="status">
        <Spinner aria-label="Loading target" /><span>Loading target…</span>
      </div>
    );
  }
  if (live.isError) {
    return (
      <div className="vr-target-detail vr-target-detail--error">
        <Alert variant="destructive">
          <AlertTitle>Could not load target</AlertTitle>
          <AlertDescription>{apiErrDetail(live.error)}</AlertDescription>
          <AlertAction><Button variant="outline" size="sm" disabled={live.isFetching} onClick={() => void live.refetch()}>Retry target query</Button></AlertAction>
        </Alert>
      </div>
    );
  }
  if (!entityLoaded) {
    return (
      <div className="vr-target-detail vr-target-detail--unresolved">
        <Alert variant="destructive">
          <AlertTitle>Target not found</AlertTitle>
          <AlertDescription>{`The requested target "${id}" could not be resolved. No target actions are available.`}</AlertDescription>
          <AlertAction><Button variant="outline" size="sm" disabled={live.isFetching} onClick={() => void live.refetch()}>Retry target query</Button></AlertAction>
        </Alert>
      </div>
    );
  }
  if (investigationsQ.isPending) {
    return (
      <div className="vr-target-detail vr-target-detail--loading flex items-center gap-2 p-4" role="status">
        <Spinner aria-label="Loading target investigations" /><span>Loading target investigations…</span>
      </div>
    );
  }
  if (investigationsQ.isError) {
    return (
      <div className="vr-target-detail vr-target-detail--error">
        <Alert variant="destructive">
          <AlertTitle>Could not load target investigations</AlertTitle>
          <AlertDescription>{apiErrDetail(investigationsQ.error)}</AlertDescription>
          <AlertAction><Button variant="outline" size="sm" disabled={investigationsQ.isFetching} onClick={() => void investigationsQ.refetch()}>Retry investigations query</Button></AlertAction>
        </Alert>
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
        <Button
          type="button"
          variant="ghost"
          className="vr-target-overview__title"
          aria-label={targetName}
          aria-expanded={operationsOpen}
          aria-controls="vrtd-operations"
          title="Target operations"
          onClick={() => setOperationsOpen((value) => !value)}
        >
          {targetName}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="vr-target-overview__xray"
          disabled={!primaryInvestigation}
          title={primaryInvestigation ? `Open X-Ray for ${primaryInvestigation.title}` : "No investigation is available for this target"}
          onClick={() => {
            if (primaryInvestigation) onOpenXray(primaryInvestigation, "overview");
          }}
        >
          Open X-Ray
        </Button>
        {onNewInvestigation ? (
          <Button type="button" variant="default" className="vr-target-overview__new-investigation" onClick={onNewInvestigation}>
            New investigation
          </Button>
        ) : null}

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
              <Button
                key={domain.id}
                type="button"
                variant="ghost"
                className="vr-target-domain"
                data-domain={domain.id}
                aria-label={domain.label}
                aria-pressed={selected}
                onClick={() => setSelectedDomainId(domain.id)}
              >
                <span className="vr-target-domain__label">{domain.label}</span>
                <span className={`vr-target-domain__count ${valueClass}`}>{value}</span>
                <span className="vr-target-domain__arrow" aria-hidden="true">→</span>
              </Button>
            );
          })}
        </nav>
      </section>

      {selectedDomain ? (
        <section className="vr-target-domain-focus" aria-labelledby="vrtd-selected-domain">
          <div className="vr-target-domain-focus__head">
            <span id="vrtd-selected-domain" className={sectionTitleCss}>{selectedDomain.label}</span>
            <span className={metaCss}>Investigation X-Ray</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedDomainId(null)}>Close</Button>
          </div>
          <div className={sectionBody}>
            <DomainInvestigations
              investigations={investigations}
              onOpenXray={(inv) => onOpenXray(inv, selectedDomain.section)}
              onNewInvestigation={onNewInvestigation}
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
            <span className={metaCss}>
              {t.kind ?? NOT_RECORDED} {"·"} {t.workspace_name ?? NOT_RECORDED} {"·"} {t.id}
            </span>
          </div>
          <StatusBadge value={t.status ?? NOT_RECORDED} />
          <StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />
          <Button type="button" variant="ghost" size="sm" onClick={() => setOperationsOpen(false)}>
            Close target operations
          </Button>
        </div>

      {/* Action toolbar -- every applicable target operation, gated on kind + state. */}
      <div className={toolbarCss}>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEditing((v) => !v)}>
          {editing ? "cancel edit" : "edit"}
        </Button>
        <ConfirmAction
          label="retry analysis"
          disabled={busy}
          title="stage-level retry of the analysis pipeline"
          description="Retry analysis? This resets failed stages to pending and re-enqueues the pipeline; completed stages are kept."
          onConfirm={() => act.mutate({ path: `${base}/resume-analysis`, okText: "analysis re-enqueued" })}
        />
        <ConfirmAction
          label="re-analyze"
          disabled={busy}
          description="Re-analyze this target? This re-runs the backend ingestion pipeline."
          onConfirm={() => act.mutate({ path: `${base}/analyze`, okText: "re-analysis enqueued" })}
        />
        <ConfirmAction
          label="re-rank"
          disabled={busy}
          description="Re-rank this target? This enqueues a new function-ranking run."
          onConfirm={() => act.mutate({ path: `${base}/rank`, okText: "ranking enqueued" })}
        />
        <ConfirmAction
          label="refresh source"
          disabled={busy}
          description="Refresh the source? This re-runs ingestion for this target; for APK targets it resets the APK analysis stages to pending and rebuilds them."
          onConfirm={() => act.mutate({ path: `${base}/refresh-source`, okText: "source refresh requested" })}
        />
        {isSource ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            title="Run architecture analysis, all 14 vulnerability skills, then the consolidated report"
            onClick={() => act.mutate({ path: `${base}/sast-audit`, okText: "SAST prepared audit dispatched: 16 skills" })}
          >
            SAST prepared audit
          </Button>
        ) : null}
        {isApk ? (
          <>
            <ConfirmAction
              label="apk static audit"
              disabled={busy}
              description="Run an APK static audit? This creates an audit investigation with one child investigation per static check and queues them for analysis."
              onConfirm={() => act.mutate({ path: `${base}/apk-static-audit`, okText: "apk static audit dispatched" })}
            />
            <ConfirmAction
              label="masvs audit"
              disabled={busy}
              description="Run a MASVS audit? This creates an audit investigation with one child investigation per MASVS control and queues them for analysis."
              onConfirm={() => act.mutate({ path: `${base}/masvs-audit`, okText: "masvs audit dispatched" })}
            />
          </>
        ) : null}
        <span className="flex-1" />
        <ConfirmAction
          label="delete"
          destructive
          disabled={busy}
          description={`Delete target "${targetName}"? This permanently deletes the target and dependent non-evidence records. The request is refused if investigations or findings still reference it.`}
          onConfirm={() => del.mutate()}
        />
      </div>

      {notice ? <Alert variant={notice.kind === "err" ? "destructive" : "default"}><AlertDescription>{notice.text}</AlertDescription></Alert> : null}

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
        <div className={kvGrid}>
          <KV label="status">
            <StatusBadge value={t.status ?? NOT_RECORDED} />
          </KV>
          <KV label="analysis state">
            <StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />
          </KV>
          <KV label="analysis started">{t.analysis_started_at ?? NOT_RECORDED}</KV>
          <KV label="analysis completed">{t.analysis_completed_at ?? NOT_RECORDED}</KV>
        </div>

        {t.analysis_state_message ? <ErrorEvidence label={failed ? "Analysis failure" : "Analysis state"} text={t.analysis_state_message} /> : null}

        <div className="flex flex-col gap-2">
          <div className={metaCss}>stages ({relevantStages.length})</div>
          {relevantStages.length === 0 ? (
            <Empty className="gap-0 border-0 p-3"><EmptyDescription>no stage records for this target.</EmptyDescription></Empty>
          ) : (
            relevantStages.map(({ name, info }) => {
              const stageFailed = (info.state ?? "").toLowerCase() === "failed";
              return (
                <div key={name} className={stageCardCss}>
                  <div className={stageHeadCss}>
                    <span className="text-xs tracking-wider text-foreground">{name.replace(/_/g, " ")}</span>
                    <StatusBadge value={info.state ?? NOT_RECORDED} />
                    {info.attempts !== null ? <span className={metaCss}>{info.attempts} attempt{info.attempts === 1 ? "" : "s"}</span> : null}
                  </div>
                  {info.started_at || info.completed_at ? (
                    <div className={metaCss}>
                      started {info.started_at ?? NOT_RECORDED} {"\u00b7"} completed {info.completed_at ?? NOT_RECORDED}
                    </div>
                  ) : null}
                  {stageFailed && info.error ? <ErrorEvidence label={`${name.replace(/_/g, " ")} failure`} text={info.error} /> : null}
                </div>
              );
            })
          )}
        </div>
      </Section>

      {/* Details -- kind-specific descriptor + languages + provenance. */}
      <Section sectionKey="details" title="details" open={open.details ?? false} onToggle={() => toggle("details")}>
        <div className={kvGrid}>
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
        <div className="flex flex-col gap-1">
          <div className={metaCss}>descriptor</div>
          {descriptor && Object.keys(descriptor).length ? (
            <StructuredValue value={descriptor} />
          ) : (
            <span className="text-xs text-muted-foreground">{NOT_RECORDED}</span>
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

      {/* Investigation-scoped secondary target ownership and comparison links. */}
      <Section sectionKey="invSettings" title="investigation settings" open={open.invSettings ?? false} onToggle={() => toggle("invSettings")}>
        <VRTargetInvestigationSettings targetId={id} />
      </Section>

      {/* Investigations scoped to this target. */}
      <Section sectionKey="investigations" title="investigations" open={open.investigations ?? false} onToggle={() => toggle("investigations")}>
        <TargetInvestigations targetId={id} endpoint="/vr/investigations" onOpenXray={onOpenXray} onNewInvestigation={onNewInvestigation} />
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
    <FieldGroup className="rounded-lg border border-border bg-muted/30 p-3">
      <Field>
        <FieldLabel htmlFor={`vr-edit-name-${t.id}`}>display name</FieldLabel>
        <Input id={`vr-edit-name-${t.id}`} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`vr-edit-primary-${t.id}`}>primary language</FieldLabel>
        <Input id={`vr-edit-primary-${t.id}`} value={primary} onChange={(event) => setPrimary(event.target.value)} placeholder="auto-detected when blank" />
      </Field>
      <Field>
        <FieldLabel htmlFor={`vr-edit-secondary-${t.id}`}>secondary languages (comma-separated)</FieldLabel>
        <Input id={`vr-edit-secondary-${t.id}`} value={secondary} onChange={(event) => setSecondary(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`vr-edit-status-${t.id}`}>status</FieldLabel>
        <Select value={status} onValueChange={(value) => { if (value !== null) setStatus(value); }}>
          <SelectTrigger id={`vr-edit-status-${t.id}`} className="w-full" aria-label="status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">active</SelectItem>
            <SelectItem value="archived">archived</SelectItem>
            <SelectItem value="quarantined">quarantined</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor={`vr-edit-tags-${t.id}`}>tags (comma-separated)</FieldLabel>
        <Input id={`vr-edit-tags-${t.id}`} value={tags} onChange={(event) => setTags(event.target.value)} />
      </Field>
      <div className="flex items-center gap-2">
        <Button type="button" disabled={!canSubmit} onClick={submit}>
          {pending ? "saving…" : "save"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          cancel
        </Button>
        {trimmedName.length === 0 ? <FieldError>name is required</FieldError> : null}
      </div>
    </FieldGroup>
  );
}
