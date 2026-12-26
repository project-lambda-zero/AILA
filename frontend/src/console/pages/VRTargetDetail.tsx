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
 * Sections are independently collapsible canonical panels: each native
 * disclosure button exposes `aria-expanded` and, while open, `aria-controls`
 * for its named region. Enter and Space use the button's native behavior.
 * Stage rows are limited to the stages
 * that apply to the target's kind, mirroring the backend
 * `_applicable_stages_for` split so structural no-op stages never render.
 */
import type { CSSProperties, JSX, ReactNode } from "react";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { asRecord, readStr } from "../../api/parse";
import { parseTargetDetail, type StageInfo, type TargetDetail } from "../../api/targetDetail";
import type { Investigation } from "../../api/types";
import { css } from "../css";
import { errorText } from "../toast";
import { Panel, QueryState } from "../ui";
import { StatusBadge } from "./badges";
import CodeBlock from "./CodeBlock";
import { CopyButton } from "./PromptViewer";
import StructuredValue from "./StructuredValue";
import TargetInvestigations from "./TargetInvestigations";


// The stages a target's kind actually runs. Mirrors the backend
// `_applicable_stages_for` (target_analysis.py): android_apk runs the APK
// pipeline, every other kind runs the legacy ingestion pipeline. The
// inapplicable set is pre-marked DONE-skipped on the row, so listing only the
// applicable stages hides those no-ops.
const CORE_STAGES = ["ingestion", "capability_profile", "function_ranking"];
const APK_STAGES = ["apk_decode", "jadx_decompile", "react_native_extract", "index_decompiled", "static_summary"];

const EM_DASH = "\u2014";

const rootCss = css("grid-column:1/-1;display:flex;flex-direction:column;gap:var(--space-3);min-width:0;font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-primary);");
const toolbarCss = css("display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;");
const kvGrid = css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:var(--space-3);margin:0;align-content:start;min-width:0;");
const kvItem = css("display:flex;flex-direction:column;gap:var(--space-1);min-width:0;");
const kvLabel = css("color:var(--text-muted);font-size:var(--text-body);font-weight:var(--weight-medium);overflow-wrap:anywhere;");
const kvVal = css("color:var(--text-primary);font-size:var(--text-body);overflow-wrap:anywhere;min-width:0;display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;margin:0;");
const contentStack = css("display:flex;flex-direction:column;gap:var(--space-3);min-width:0;");
const metaCss = css("font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);");
const stageCardCss = css("border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-sunk);padding:var(--space-3);display:flex;flex-direction:column;gap:var(--space-2);min-width:0;");
const stageHeadCss = css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;font-size:var(--text-body);");
const noticeOkCss = css("margin:0;padding:var(--space-2) var(--space-3);border:1px solid var(--status-ok);border-radius:var(--radius-sm);background:color-mix(in srgb,var(--status-ok) 10%,transparent);color:var(--text-primary);font-size:var(--text-body);overflow-wrap:anywhere;");
const noticeErrCss = css("margin:0;padding:var(--space-2) var(--space-3);border:1px solid var(--status-err,#d64545);border-radius:var(--radius-sm);background:color-mix(in srgb,var(--status-err,#d64545) 10%,transparent);color:var(--text-primary);font-size:var(--text-body);overflow-wrap:anywhere;");
const editBoxCss = css("border:1px solid var(--accent);border-radius:var(--radius-sm);background:var(--surface-sunk);padding:var(--space-3);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:var(--space-3);");
const editLabelCss = css("display:flex;flex-direction:column;gap:var(--space-1);font-size:var(--text-body);color:var(--text-muted);");
const EDIT_INPUT = "min-height:var(--control-h);width:100%;box-sizing:border-box;background:var(--surface-card);border:1px solid var(--border-soft);border-radius:var(--radius-sm);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);padding:var(--space-2) var(--space-3);";

const BTN_BASE =
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-medium);text-align:center;";

function btnStyle(variant: "primary" | "ghost" | "warn", disabled: boolean): CSSProperties {
  const cursor = disabled ? "default" : "cursor:pointer;";
  const dim = disabled ? "opacity:0.45;" : "";
  if (variant === "primary") {
    return css(`${BTN_BASE}border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);${cursor}${dim}`);
  }
  const color = variant === "warn" ? "var(--status-warn,#e6b84c)" : "var(--accent)";
  return css(`${BTN_BASE}border:1px solid ${color}66;background:transparent;color:${color};${cursor}${dim}`);
}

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
  return (
    <Panel
      title={title}
      status={right}
      actions={
        <button
          className="ui-button"
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={onToggle}
        >
          {open ? `Hide ${title}` : `Show ${title}`}
        </button>
      }
    >
      {open ? <div id={panelId} role="region" aria-label={title} style={contentStack}>{children}</div> : null}
    </Panel>
  );
}

function ErrorEvidence({ label, text }: { label: string; text: string }): JSX.Element {
  return (
    <div style={contentStack}>
      <div style={css("display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--space-2);")}>
        <strong>{label}</strong>
        <CopyButton text={text} label={`Copy ${label.toLowerCase()}`} />
      </div>
      <CodeBlock code={text} language="text" />
    </div>
  );
}

function KV({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div style={kvItem}>
      <dt style={kvLabel}>{label}</dt>
      <dd style={kvVal}>{children}</dd>
    </div>
  );
}

export interface VRTargetDetailProps {
  /** The selected target row (VRTargetSummary shape) from the list query. */
  row: Record<string, unknown>;
  /** Opens the X-Ray for one investigation (registry wires the module key). */
  onOpenXray: (inv: Investigation) => void;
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
  const failed = (t.analysis_state ?? "").toLowerCase() === "failed";

  const [open, setOpen] = useState<Record<string, boolean>>({ status: true });
  const toggle = (key: string): void => setOpen((cur) => ({ ...cur, [key]: !cur[key] }));

  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [editing, setEditing] = useState(false);

  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ["vr-target-detail", id] });
    void qc.invalidateQueries({ queryKey: ["datapage"] });
    void qc.invalidateQueries({ queryKey: ["target-investigations"] });
  };

  const act = useMutation({
    mutationFn: (v: { path: string; okText: string }) => apiFetch<unknown>(v.path, { method: "POST" }),
    onSuccess: (_data, v) => {
      setNotice({ kind: "ok", text: v.okText });
      refresh();
    },
    onError: (e) => setNotice({ kind: "err", text: errorText(e, "The action failed. Try again.") }),
  });

  const del = useMutation({
    mutationFn: () => apiFetch<unknown>(`/vr/targets/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      setDeleted(true);
      void qc.invalidateQueries({ queryKey: ["datapage"] });
    },
    onError: (e) => setNotice({ kind: "err", text: errorText(e, "Could not delete the target. Try again.") }),
  });

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<unknown>(`/vr/targets/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: () => {
      setNotice({ kind: "ok", text: "Target updated" });
      setEditing(false);
      refresh();
    },
    onError: (e) => setNotice({ kind: "err", text: errorText(e, "Could not update the target. Your edits are preserved; try again.") }),
  });

  const busy = act.isPending || del.isPending || patch.isPending;
  const base = `/vr/targets/${encodeURIComponent(id)}`;

  if (deleted) {
    return (
      <div style={rootCss}>
        <p role="status" style={noticeOkCss}>Target deleted. Close this panel with the × control above.</p>
      </div>
    );
  }

  const stageOrder = isApk ? APK_STAGES : CORE_STAGES;
  const relevantStages = stageOrder
    .map((name) => ({ name, info: t.analysis_stages[name] ?? null }))
    .filter((s): s is { name: string; info: StageInfo } => s.info !== null);

  const tags = t.tags;
  const secondary = t.secondary_languages;
  const apkOverview = t.apk_overview;
  const descriptor = t.descriptor;

  return (
    <div style={rootCss}>
      <Panel
        title={t.display_name || "Target"}
        eyebrow={
          <span>
            {t.kind ?? "Target"} · <code style={css("font-family:var(--font-mono);font-size:var(--text-body);overflow-wrap:anywhere;")}>{id}</code>
          </span>
        }
        status={<StatusBadge value={t.analysis_state ?? "Unknown"} tone={analysisTone(t.analysis_state)} />}
        actions={<CopyButton text={id} label="Copy target ID" />}
      />
      {live.isError ? (
        <>
          <QueryState error={live.error} onRetry={() => { void live.refetch(); }} />
          <p style={{ ...metaCss, margin: 0, fontSize: "var(--text-body)", color: "var(--text-primary)" }}>Showing the last available target data.</p>
        </>
      ) : null}

      {/* Action toolbar -- every applicable target operation, gated on kind + state. */}
      <div role="group" style={toolbarCss} aria-label="Target actions">
        <button type="button" disabled={busy} onClick={() => setEditing((v) => !v)} style={btnStyle("ghost", busy)}>
          {editing ? "Cancel editing" : "Edit target"}
        </button>
        <button
          type="button"
          disabled={busy}
          title="Retry incomplete stages of the analysis pipeline"
          onClick={() => act.mutate({ path: `${base}/resume-analysis`, okText: "Analysis re-enqueued" })}
          style={btnStyle(failed ? "primary" : "ghost", busy)}
        >
          Retry analysis
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => act.mutate({ path: `${base}/analyze`, okText: "Re-analysis enqueued" })}
          style={btnStyle("ghost", busy)}
        >
          Re-analyze
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => act.mutate({ path: `${base}/rank`, okText: "Ranking enqueued" })}
          style={btnStyle("ghost", busy)}
        >
          Re-rank
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => act.mutate({ path: `${base}/refresh-source`, okText: "Source refresh requested" })}
          style={btnStyle("ghost", busy)}
        >
          Refresh source
        </button>
        {isApk ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => act.mutate({ path: `${base}/apk-static-audit`, okText: "APK static audit dispatched" })}
              style={btnStyle("ghost", busy)}
            >
              Run APK static audit
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => act.mutate({ path: `${base}/masvs-audit`, okText: "MASVS audit dispatched" })}
              style={btnStyle("ghost", busy)}
            >
              Run MASVS audit
            </button>
          </>
        ) : null}
        <span style={css("flex:1;")} />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Delete ${t.display_name || "this target"}? This cannot be undone.`)) del.mutate();
          }}
          style={btnStyle("warn", busy)}
        >
          Delete target
        </button>
      </div>

      {notice ? <p role={notice.kind === "err" ? "alert" : "status"} style={notice.kind === "ok" ? noticeOkCss : noticeErrCss}>{notice.text}</p> : null}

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
        title="Status & analysis"
        open={open.status ?? true}
        onToggle={() => toggle("status")}
        right={<StatusBadge value={t.analysis_state ?? "Unknown"} tone={analysisTone(t.analysis_state)} />}
      >
        <dl style={kvGrid}>
          <KV label="Target status"><StatusBadge value={t.status ?? "Unknown"} /></KV>
          <KV label="Analysis state"><StatusBadge value={t.analysis_state ?? "Unknown"} tone={analysisTone(t.analysis_state)} /></KV>
          <KV label="Analysis started">{t.analysis_started_at ?? EM_DASH}</KV>
          <KV label="Analysis completed">{t.analysis_completed_at ?? EM_DASH}</KV>
        </dl>

        {t.analysis_state_message ? (
          failed ? (
            <>
              <p role="alert" style={noticeErrCss}>Analysis failed. Review the diagnostic below, then use Retry analysis.</p>
              <ErrorEvidence label="Analysis diagnostic" text={t.analysis_state_message} />
            </>
          ) : (
            <p style={css("margin:0;max-width:var(--content-measure);font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);white-space:pre-wrap;overflow-wrap:anywhere;")}>
              {t.analysis_state_message}
            </p>
          )
        ) : null}

        <div style={contentStack}>
          <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>Stages ({relevantStages.length})</h3>
          {relevantStages.length === 0 ? (
            <QueryState empty emptyTitle="No stage records" emptyText="No applicable analysis stages have been recorded for this target." />
          ) : (
            relevantStages.map(({ name, info }) => {
              const stageFailed = (info.state ?? "").toLowerCase() === "failed";
              const stageName = name.replace(/_/g, " ");
              return (
                <article key={name} aria-label={stageName} style={stageCardCss}>
                  <div style={stageHeadCss}>
                    <strong>{stageName}</strong>
                    <StatusBadge value={info.state ?? "Unknown"} />
                    {info.attempts !== null ? <span style={metaCss}>{info.attempts} attempt{info.attempts === 1 ? "" : "s"}</span> : null}
                  </div>
                  {info.started_at || info.completed_at ? (
                    <div style={metaCss}>
                      Started {info.started_at ?? EM_DASH} · Completed {info.completed_at ?? EM_DASH}
                    </div>
                  ) : null}
                  {stageFailed && info.error ? <ErrorEvidence label={`${stageName} error`} text={info.error} /> : null}
                </article>
              );
            })
          )}
        </div>
      </Section>

      {/* Details -- kind-specific descriptor + languages + provenance. */}
      <Section sectionKey="details" title="Details" open={open.details ?? false} onToggle={() => toggle("details")}>
        <dl style={kvGrid}>
          <KV label="Kind">{t.kind ?? EM_DASH}</KV>
          <KV label="Workspace">{t.workspace_name ?? EM_DASH}</KV>
          <KV label="Primary language">{t.primary_language ?? EM_DASH}</KV>
          <KV label="Secondary languages">{secondary.length ? secondary.join(", ") : EM_DASH}</KV>
          {t.uploaded_filename ? (
            <KV label="Uploaded file">
              <span style={css("overflow-wrap:anywhere;")}>{t.uploaded_filename}</span>
              <CopyButton text={t.uploaded_filename} label="Copy filename" />
            </KV>
          ) : null}
          {isApk && t.android_package_name ? <KV label="Package">{t.android_package_name}</KV> : null}
          <KV label="Tags">{tags.length ? tags.join(", ") : EM_DASH}</KV>
          <KV label="Created">{t.created_at ?? EM_DASH}</KV>
          <KV label="Updated">{t.updated_at ?? EM_DASH}</KV>
        </dl>
        <div style={contentStack}>
          <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>Descriptor</h3>
          {descriptor && Object.keys(descriptor).length ? (
            <StructuredValue value={descriptor} />
          ) : (
            <QueryState empty emptyTitle="No descriptor" emptyText="No target descriptor has been recorded." />
          )}
        </div>
      </Section>

      {/* APK overview -- android_apk only, absent (no empty card) otherwise. */}
      {isApk && apkOverview && Object.keys(apkOverview).length ? (
        <Section sectionKey="apk" title="APK overview" open={open.apk ?? false} onToggle={() => toggle("apk")}>
          <StructuredValue value={apkOverview} />
        </Section>
      ) : null}

      {/* Investigations scoped to this target. */}
      <Section sectionKey="investigations" title="Investigations" open={open.investigations ?? false} onToggle={() => toggle("investigations")}>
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
    <form
      aria-label="Edit target"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      style={editBoxCss}
    >
      <label style={editLabelCss}>
        Display name
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} style={css(EDIT_INPUT)} required />
      </label>
      <label style={editLabelCss}>
        Primary language
        <input value={primary} onChange={(e) => setPrimary(e.target.value)} placeholder="Auto-detected when blank" style={css(EDIT_INPUT)} />
      </label>
      <label style={editLabelCss}>
        Secondary languages (comma-separated)
        <input value={secondary} onChange={(e) => setSecondary(e.target.value)} style={css(EDIT_INPUT)} />
      </label>
      <label style={editLabelCss}>
        Status
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={css(EDIT_INPUT)}>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="quarantined">Quarantined</option>
        </select>
      </label>
      <label style={editLabelCss}>
        Tags (comma-separated)
        <input value={tags} onChange={(e) => setTags(e.target.value)} style={css(EDIT_INPUT)} />
      </label>
      <div style={css("grid-column:1/-1;display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;")}>
        <button type="submit" disabled={!canSubmit} style={btnStyle("primary", !canSubmit)}>
          {pending ? "Saving…" : "Save changes"}
        </button>
        <button type="button" disabled={pending} onClick={onCancel} style={btnStyle("ghost", pending)}>
          Cancel
        </button>
        {trimmedName.length === 0 ? <span role="alert" style={css("font-size:var(--text-body);color:var(--status-warn);")}>Enter a display name before saving.</span> : null}
      </div>
    </form>
  );
}
