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
 * Sections are independently collapsible panels: each native <button> header
 * carries `aria-expanded` and `aria-controls` pointing at its region panel id
 * (`aria-labelledby` back), keyboard-operable. The overview also retains target
 * identity, derives Carbon phases from the same persisted stage records, and
 * exposes the VR result-domain index. Domain selection reveals the existing
 * target-investigation navigation; investigation rows launch the corresponding
 * X-Ray section through the same callback.
 *
 * Stage rows are limited to the stages
 * that apply to the target's kind, mirroring the backend
 * `_applicable_stages_for` split so structural no-op stages never render.
 */
import type { JSX, ReactNode } from "react";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ContainedList, ContainedListItem, ProgressIndicator, ProgressStep, Tag } from "@carbon/react";

import { apiFetch } from "../../api/client";
import { asRecord, readStr } from "../../api/parse";
import { parseTargetDetail, type StageInfo, type TargetDetail } from "../../api/targetDetail";
import type { Investigation } from "../../api/types";
import { css } from "../css";
import { StatusBadge } from "./badges";
import StructuredValue from "./StructuredValue";
import SastAuditResults from "./SastAuditResults";
import TargetInvestigations from "./TargetInvestigations";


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

/** Build the Carbon phase model only from applicable, persisted stage records.
 * The first unfinished record is current: Carbon marks every preceding step
 * complete, so choosing a later running record could otherwise invent completion
 * for an earlier pending or failed record. */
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

const NOT_RECORDED = "Not recorded";

const rootCss = css("grid-column:1/-1;display:flex;flex-direction:column;gap:var(--space-3);min-width:0;font-family:var(--font-mono);");
const toolbarCss = css("display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;");
const kvGrid = css("display:grid;grid-template-columns:minmax(120px,160px) 1fr;gap:var(--space-1) var(--space-3);font-size:13px;align-content:start;min-width:0;");
const kvLabel = css("font-size:12px;color:var(--text-faint);letter-spacing:0.04em;word-break:break-word;");
const kvVal = css("font-size:13px;color:var(--text-primary);word-break:break-word;min-width:0;display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");
const sectionBox = css("border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:color-mix(in srgb,var(--surface-card) 84%,transparent);overflow:hidden;");
const sectionBody = css("padding:var(--space-3);display:flex;flex-direction:column;gap:var(--space-3);min-width:0;");
const sectionTitleCss = css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-primary);");
const metaCss = css("font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-faint);");
const identityCss = css("display:flex;align-items:flex-start;justify-content:space-between;gap:var(--space-3);flex-wrap:wrap;padding:var(--space-2) 0;");
const identityTextCss = css("display:flex;flex-direction:column;gap:var(--space-1);min-width:0;");
const identityNameCss = css("font-size:20px;line-height:1.3;color:var(--text-primary);overflow-wrap:anywhere;");
const identityBadgesCss = css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");
const phaseOverviewCss = css("max-width:100%;overflow-x:auto;padding:var(--space-2) 0;");
const domainFocusHeadCss = css("display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);flex-wrap:wrap;min-height:var(--control-h);padding:var(--space-2) var(--space-3);border-bottom:1px solid var(--border);background:var(--surface-chrome);");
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
      <div style={rootCss}>
        <div style={noticeOkCss}>target deleted &mdash; close this panel with the {"\u2715"} above.</div>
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

  return (
    <div style={rootCss}>
      <section aria-label="Target identity" style={identityCss}>
        <div style={identityTextCss}>
          <span style={identityNameCss}>{targetName}</span>
          <span style={metaCss}>
            {t.kind ?? NOT_RECORDED} {"\u00b7"} {t.workspace_name ?? NOT_RECORDED} {"\u00b7"} {t.id}
          </span>
        </div>
        <div style={identityBadgesCss}>
          <StatusBadge value={t.status ?? NOT_RECORDED} />
          <StatusBadge value={t.analysis_state ?? NOT_RECORDED} tone={analysisTone(t.analysis_state)} />
        </div>
      </section>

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

        {relevantStages.length > 0 ? (
          <div style={phaseOverviewCss}>
            <ProgressIndicator
              aria-label="Target analysis phases"
              currentIndex={phaseModel.currentIndex}
              spaceEqually
            >
              {relevantStages.map((phase) => (
                <ProgressStep
                  key={phase.name}
                  complete={phase.complete}
                  invalid={phase.invalid}
                  label={phase.label}
                  secondaryLabel={phase.secondaryLabel}
                  description={`${phase.label}: ${phase.secondaryLabel}`}
                />
              ))}
            </ProgressIndicator>
          </div>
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

      <div style={sectionBox}>
        <ContainedList label="Result domains" kind="on-page" size="md">
          {RESULT_DOMAINS.map((domain) => (
            <ContainedListItem
              key={domain.id}
              onClick={() => setSelectedDomainId(domain.id)}
              action={<Tag size="sm">{selectedDomainId === domain.id ? "Selected" : "Open"}</Tag>}
            >
              {domain.label}
            </ContainedListItem>
          ))}
        </ContainedList>
      </div>

      {selectedDomain ? (
        <section aria-labelledby="vrtd-selected-domain" style={sectionBox}>
          <div style={domainFocusHeadCss}>
            <span id="vrtd-selected-domain" style={sectionTitleCss}>{selectedDomain.label}</span>
            <Tag size="sm">Investigation X-Ray</Tag>
          </div>
          <div style={sectionBody}>
            <TargetInvestigations
              targetId={id}
              endpoint="/vr/investigations"
              onOpenXray={(inv) => onOpenXray(inv, selectedDomain.section)}
            />
          </div>
        </section>
      ) : null}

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
