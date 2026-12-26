/**
 * Merged in-window drill-down for a fuzz campaign row: keyboard-operable
 * accordion with three sections -- the campaign's telemetry chart, the
 * proposals for the target that owns the campaign (pending ones carry
 * accept/reject controls), and the crashes recorded against the campaign
 * itself (each with a triage control that appends to its triage chain).
 *
 * Renders inline the same envelope + typography the rest of the console uses
 * (css() helper + CSS vars from frontend/src/styles/globals.css). All
 * sections are collapsed by default; each canonical panel has a native
 * disclosure button with `aria-expanded` and named-region relationships.
 * Enter and Space use the button's built-in keyboard behavior.
 */

import { useState } from "react";
import type { CSSProperties, JSX } from "react";

import { useAuth } from "../../api/auth";
import {
  CRASH_TRIAGE_VERDICTS,
  useAcceptFuzzProposal,
  useFuzzCrashes,
  useFuzzProposals,
  useRejectFuzzProposal,
  useTriageFuzzCrash,
  type CrashTriageVerdict,
  type FuzzCrashRow,
  type FuzzProposalAcceptBody,
  type FuzzProposalRow,
} from "../../api/fuzz";
import { asRecord } from "../../api/parse";
import { css } from "../css";
import { errorText, toast } from "../toast";
import { Panel, QueryState } from "../ui";
import { SeverityBadge, StatusBadge } from "./badges";
import CodeBlock from "./CodeBlock";
import FuzzTelemetryChart from "./FuzzTelemetryChart";
import { CopyButton } from "./PromptViewer";

export interface FuzzCampaignDetailProps {
  campaignId: string;
  targetId: string;
  /** Campaign status from the list row; telemetry polls while "running". */
  campaignStatus: string;
}

type SectionKey = "telemetry" | "proposals" | "crashes";

const SECTION_BODY_CSS: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-3);min-width:0;font-family:var(--font-sans);font-size:var(--text-body);",
);

const META_LINE_CSS: CSSProperties = css(
  "display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-3);margin:0;font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-muted);",
);

const KEY_CSS: CSSProperties = css(
  "font-size:var(--text-body);font-weight:var(--weight-medium);color:var(--text-muted);margin-right:var(--space-1);",
);

const CODE_LABEL_CSS: CSSProperties = css(
  "font-size:var(--text-body);font-weight:var(--weight-medium);color:var(--text-primary);overflow-wrap:anywhere;",
);

const ERROR_CSS: CSSProperties = css(
  "margin:0;padding:var(--space-2) var(--space-3);border:1px solid var(--status-err,#d64545);border-radius:var(--radius-sm);background:color-mix(in srgb,var(--status-err,#d64545) 8%,transparent);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);overflow-wrap:anywhere;",
);

const PROSE_CSS: CSSProperties = css(
  "margin:0;max-width:var(--content-measure);font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;",
);

function metaChip(label: string, value: string | number | null | undefined): JSX.Element | null {
  if (value === null || value === undefined || value === "") return null;
  return (
    <span key={label} style={css("min-width:0;overflow-wrap:anywhere;")}>
      <span style={KEY_CSS}>{label}</span>
      <span>{String(value)}</span>
    </span>
  );
}

const INPUT_CSS: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-3);border:1px solid var(--border-soft);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);border-radius:var(--radius-sm);min-width:0;box-sizing:border-box;width:100%;",
);

const FIELD_LABEL_CSS: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-1);font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-primary);min-width:0;",
);

const BTN_CSS: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--border-soft);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);cursor:pointer;border-radius:var(--radius-sm);",
);

const BTN_PRIMARY_CSS: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-medium);cursor:pointer;border-radius:var(--radius-sm);",
);

const BTN_WARN_CSS: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--status-warn);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);cursor:pointer;border-radius:var(--radius-sm);",
);

const PANEL_CSS: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-3);padding:var(--space-3);border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:var(--radius-sm);min-width:0;",
);

const FORM_GRID_CSS: CSSProperties = css(
  "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:var(--space-3);",
);

/** Parse an optional JSON-object textarea. Empty -> undefined; anything but a
 * JSON object -> an error string for the inline validation line. */
function parseJsonObject(text: string, label: string): Record<string, unknown> | undefined | string {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return `${label} is not valid JSON`;
  }
  const obj = asRecord(parsed);
  return obj ?? `${label} must be a JSON object`;
}

/** Inclusive integer range check for optional numeric overrides. Empty ->
 * undefined; out of range / non-integer -> error string. */
function parseIntField(text: string, label: string, min: number, max: number): number | undefined | string {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < min || n > max) return `${label} must be an integer ${min}..${max}`;
  return n;
}

function AcceptProposalForm({
  row,
  targetId,
  onClose,
}: {
  row: FuzzProposalRow;
  targetId: string;
  onClose: () => void;
}): JSX.Element {
  const accept = useAcceptFuzzProposal(targetId);
  const [name, setName] = useState("");
  const [engineId, setEngineId] = useState("");
  const [strategyId, setStrategyId] = useState("");
  const [duration, setDuration] = useState("");
  const [systemId, setSystemId] = useState("");
  const [engineConfig, setEngineConfig] = useState("");
  const [strategyConfig, setStrategyConfig] = useState("");
  const [autoLaunch, setAutoLaunch] = useState(true);
  const [skipPrepare, setSkipPrepare] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    const body: FuzzProposalAcceptBody = { auto_launch: autoLaunch, skip_prepare: skipPrepare };
    if (name.trim()) body.name = name.trim();
    if (engineId.trim()) body.engine_id = engineId.trim();
    if (strategyId.trim()) body.strategy_id = strategyId.trim();
    if (reason.trim()) body.decision_reason = reason.trim();
    const dur = parseIntField(duration, "duration hours", 1, 720);
    const sys = parseIntField(systemId, "analysis system id", 1, Number.MAX_SAFE_INTEGER);
    const ec = parseJsonObject(engineConfig, "engine config");
    const sc = parseJsonObject(strategyConfig, "strategy config");
    for (const v of [dur, sys, ec, sc]) {
      if (typeof v === "string") {
        setError(v);
        return;
      }
    }
    if (typeof dur === "number") body.duration_hours = dur;
    if (typeof sys === "number") body.analysis_system_id = sys;
    if (ec && typeof ec === "object") body.engine_config = ec;
    if (sc && typeof sc === "object") body.strategy_config = sc;
    setError(null);
    accept.mutate(
      { proposalId: row.id, body },
      {
        onSuccess: (res) => {
          toast.success(
            `Proposal accepted · campaign ${res.campaign_id.slice(0, 8)} ${res.auto_launched ? "launched" : "created"}`,
          );
          onClose();
        },
        onError: (e) => toast.fail("accept proposal", e),
      },
    );
  };

  return (
    <form
      aria-label="Accept proposal"
      onSubmit={(event) => {
        event.preventDefault();
        if (!accept.isPending) submit();
      }}
      style={PANEL_CSS}
    >
      <p style={css("margin:0;font-size:var(--text-body);color:var(--text-muted);")}>
        Blank fields use the proposal, target, and project defaults.
      </p>
      <div style={FORM_GRID_CSS}>
        <label style={FIELD_LABEL_CSS}>
          Campaign name
          <input style={INPUT_CSS} value={name} maxLength={255} onChange={(e) => setName(e.target.value)} />
        </label>
        <label style={FIELD_LABEL_CSS}>
          Engine ID
          <input
            style={INPUT_CSS}
            value={engineId}
            maxLength={32}
            placeholder={row.suggested_engine_id ?? ""}
            onChange={(e) => setEngineId(e.target.value)}
          />
        </label>
        <label style={FIELD_LABEL_CSS}>
          Strategy ID
          <input
            style={INPUT_CSS}
            value={strategyId}
            maxLength={32}
            placeholder={row.suggested_strategy_id ?? ""}
            onChange={(e) => setStrategyId(e.target.value)}
          />
        </label>
        <label style={FIELD_LABEL_CSS}>
          Duration hours (1–720)
          <input
            style={INPUT_CSS}
            type="number"
            min={1}
            max={720}
            value={duration}
            placeholder={row.suggested_duration_hours !== null ? String(row.suggested_duration_hours) : ""}
            onChange={(e) => setDuration(e.target.value)}
          />
        </label>
        <label style={FIELD_LABEL_CSS}>
          Analysis system ID
          <input
            style={INPUT_CSS}
            type="number"
            min={1}
            value={systemId}
            placeholder="Project default"
            onChange={(e) => setSystemId(e.target.value)}
          />
        </label>
      </div>
      <div style={FORM_GRID_CSS}>
        <label style={FIELD_LABEL_CSS}>
          Engine config (JSON object)
          <textarea
            style={{ ...INPUT_CSS, minHeight: 112, resize: "vertical", fontFamily: "var(--font-mono)" }}
            value={engineConfig}
            onChange={(e) => setEngineConfig(e.target.value)}
          />
        </label>
        <label style={FIELD_LABEL_CSS}>
          Strategy config (JSON object)
          <textarea
            style={{ ...INPUT_CSS, minHeight: 112, resize: "vertical", fontFamily: "var(--font-mono)" }}
            value={strategyConfig}
            onChange={(e) => setStrategyConfig(e.target.value)}
          />
        </label>
      </div>
      <label style={FIELD_LABEL_CSS}>
        Decision reason
        <textarea
          style={{ ...INPUT_CSS, minHeight: 80, resize: "vertical" }}
          value={reason}
          maxLength={2048}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div style={css("display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-3);font-size:var(--text-body);color:var(--text-primary);")}>
        <label style={css("display:flex;align-items:center;gap:var(--space-2);min-height:var(--control-h);cursor:pointer;")}>
          <input type="checkbox" checked={autoLaunch} onChange={(e) => setAutoLaunch(e.target.checked)} />
          Auto-launch after prepare
        </label>
        <label style={css("display:flex;align-items:center;gap:var(--space-2);min-height:var(--control-h);cursor:pointer;")}>
          <input type="checkbox" checked={skipPrepare} onChange={(e) => setSkipPrepare(e.target.checked)} />
          Skip prepare (harness already on the workstation)
        </label>
      </div>
      {error ? <p role="alert" style={ERROR_CSS}>{error}</p> : null}
      {accept.isError ? <p role="alert" style={ERROR_CSS}>Could not accept the proposal: {errorText(accept.error)}. Your entries are preserved; try again.</p> : null}
      <div style={css("display:flex;flex-wrap:wrap;gap:var(--space-2);justify-content:flex-end;")}>
        <button type="button" style={BTN_CSS} onClick={onClose} disabled={accept.isPending}>
          Cancel
        </button>
        <button type="submit" style={BTN_PRIMARY_CSS} disabled={accept.isPending}>
          {accept.isPending ? "Preparing…" : "Accept proposal"}
        </button>
      </div>
    </form>
  );
}

function RejectProposalForm({
  row,
  targetId,
  onClose,
}: {
  row: FuzzProposalRow;
  targetId: string;
  onClose: () => void;
}): JSX.Element {
  const reject = useRejectFuzzProposal(targetId);
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  const submit = (): void => {
    reject.mutate(
      { proposalId: row.id, decisionReason: trimmed },
      {
        onSuccess: () => {
          toast.success("Proposal rejected");
          onClose();
        },
        onError: (e) => toast.fail("reject proposal", e),
      },
    );
  };
  return (
    <form
      aria-label="Reject proposal"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed && !reject.isPending) submit();
      }}
      style={PANEL_CSS}
    >
      <label style={FIELD_LABEL_CSS}>
        Rejection reason
        <textarea
          style={{ ...INPUT_CSS, minHeight: 96, resize: "vertical" }}
          value={reason}
          maxLength={2048}
          onChange={(e) => setReason(e.target.value)}
          required
        />
      </label>
      {reject.isError ? <p role="alert" style={ERROR_CSS}>Could not reject the proposal: {errorText(reject.error)}. Your reason is preserved; try again.</p> : null}
      <div style={css("display:flex;flex-wrap:wrap;gap:var(--space-2);justify-content:flex-end;")}>
        <button type="button" style={BTN_CSS} onClick={onClose} disabled={reject.isPending}>
          Cancel
        </button>
        <button type="submit" style={BTN_WARN_CSS} disabled={reject.isPending || !trimmed}>
          {reject.isPending ? "Rejecting…" : "Reject proposal"}
        </button>
      </div>
    </form>
  );
}

function CodeEvidence({ label, code, language }: { label: string; code: string; language?: string }): JSX.Element {
  return (
    <div style={css("display:flex;flex-direction:column;gap:var(--space-2);min-width:0;")}>
      <div style={css("display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--space-2);")}>
        <span style={CODE_LABEL_CSS}>{label}</span>
        <CopyButton text={code} label={`Copy ${label.split(" · ")[0].toLowerCase()}`} />
      </div>
      <CodeBlock code={code} language={language} />
    </div>
  );
}

function ProposalCard({ row, targetId }: { row: FuzzProposalRow; targetId: string }): JSX.Element {
  const [decision, setDecision] = useState<"accept" | "reject" | null>(null);
  const pending = row.status === "pending";
  return (
    <Panel
      title={row.profile || "Fuzz proposal"}
      eyebrow={<code style={css("font-family:var(--font-mono);font-size:var(--text-body);overflow-wrap:anywhere;")}>{row.id}</code>}
      status={<StatusBadge value={row.status} />}
      actions={<CopyButton text={row.id} label="Copy proposal ID" />}
    >
      <div style={META_LINE_CSS}>
        {metaChip("Confidence", row.confidence)}
        {metaChip("Language", row.harness_language)}
        {metaChip("Engine", row.suggested_engine_id)}
        {metaChip("Strategy", row.suggested_strategy_id)}
      </div>
      {row.harness_build_command ? <CodeEvidence label="Build command" code={row.harness_build_command} language="shell" /> : null}
      {row.harness_source ? (
        <CodeEvidence
          label={row.harness_target_path ? `Harness source · ${row.harness_target_path}` : "Harness source"}
          code={row.harness_source}
          language={row.harness_language ?? undefined}
        />
      ) : null}
      {row.rationale ? <p style={PROSE_CSS}>{row.rationale}</p> : null}
      {row.accepted_campaign_id ? <div style={META_LINE_CSS}>{metaChip("Campaign", row.accepted_campaign_id)}</div> : null}
      {pending && decision === null ? (
        <div style={css("display:flex;flex-wrap:wrap;gap:var(--space-2);")}>
          <button type="button" style={BTN_PRIMARY_CSS} onClick={() => setDecision("accept")}>
            Accept proposal…
          </button>
          <button type="button" style={BTN_WARN_CSS} onClick={() => setDecision("reject")}>
            Reject proposal…
          </button>
        </div>
      ) : null}
      {pending && decision === "accept" ? (
        <AcceptProposalForm row={row} targetId={targetId} onClose={() => setDecision(null)} />
      ) : null}
      {pending && decision === "reject" ? (
        <RejectProposalForm row={row} targetId={targetId} onClose={() => setDecision(null)} />
      ) : null}
    </Panel>
  );
}

const VERDICT_LABEL = {
  untriaged: "Untriaged",
  security_relevant: "Security relevant",
  likely_harmless: "Likely harmless",
  duplicate: "Duplicate",
  needs_manual_review: "Needs manual review",
} satisfies Record<CrashTriageVerdict, string>;

function isVerdict(v: string): v is CrashTriageVerdict {
  return CRASH_TRIAGE_VERDICTS.some((k) => k === v);
}

function CrashTriageControl({ row }: { row: FuzzCrashRow }): JSX.Element {
  const triage = useTriageFuzzCrash(row.campaign_id);
  const actor = useAuth((s) => s.user?.username ?? s.user?.id ?? "");
  const [verdict, setVerdict] = useState<CrashTriageVerdict>(row.triage_verdict);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const submit = (): void => {
    triage.mutate(
      {
        crashId: row.id,
        event: { at: new Date().toISOString(), actor, verdict, reason: reason.trim(), notes: notes.trim() },
      },
      {
        onSuccess: () => {
          toast.success(`Crash triaged · ${VERDICT_LABEL[verdict]}`);
          setReason("");
          setNotes("");
        },
        onError: (e) => toast.fail("triage crash", e),
      },
    );
  };
  return (
    <form
      aria-label="Triage crash"
      onSubmit={(event) => {
        event.preventDefault();
        if (actor && !triage.isPending) submit();
      }}
      style={PANEL_CSS}
    >
      <div style={FORM_GRID_CSS}>
        <label style={FIELD_LABEL_CSS}>
          Verdict
          <select
            style={INPUT_CSS}
            value={verdict}
            onChange={(e) => {
              if (isVerdict(e.target.value)) setVerdict(e.target.value);
            }}
          >
            {CRASH_TRIAGE_VERDICTS.map((v) => (
              <option key={v} value={v}>
                {VERDICT_LABEL[v]}
              </option>
            ))}
          </select>
        </label>
        <label style={FIELD_LABEL_CSS}>
          Reason
          <input style={INPUT_CSS} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      <label style={FIELD_LABEL_CSS}>
        Notes
        <textarea
          style={{ ...INPUT_CSS, minHeight: 96, resize: "vertical" }}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      {!actor ? <p role="alert" style={ERROR_CSS}>A signed-in operator is required to record triage.</p> : null}
      {triage.isError ? <p role="alert" style={ERROR_CSS}>Could not record triage: {errorText(triage.error)}. Your entries are preserved; try again.</p> : null}
      <div style={css("display:flex;justify-content:flex-end;")}>
        <button type="submit" style={BTN_PRIMARY_CSS} disabled={triage.isPending || !actor}>
          {triage.isPending ? "Saving…" : "Record triage"}
        </button>
      </div>
    </form>
  );
}

function CrashCard({ row }: { row: FuzzCrashRow }): JSX.Element {
  const [triageOpen, setTriageOpen] = useState(false);
  const hexNote =
    row.reproducer_head_truncated_size !== null && row.reproducer_head_truncated_size !== undefined
      ? ` (first ${row.reproducer_head_truncated_size} bytes)`
      : "";
  const triageId = `crash-triage-${row.id}`;
  return (
    <Panel
      title={row.crash_type || "Recorded crash"}
      eyebrow={<code style={css("font-family:var(--font-mono);font-size:var(--text-body);overflow-wrap:anywhere;")}>{row.id}</code>}
      status={
        <div style={css("display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);")}>
          <span>Severity <SeverityBadge value={row.severity} /></span>
          <span>Verdict <StatusBadge value={VERDICT_LABEL[row.triage_verdict]} /></span>
        </div>
      }
      actions={<CopyButton text={row.id} label="Copy crash ID" />}
    >
      <div style={META_LINE_CSS}>{metaChip("Stack hash", row.stack_hash)}</div>
      {row.triage_reason ? <p style={PROSE_CSS}>{row.triage_reason}</p> : null}
      {row.stack_trace ? <CodeEvidence label="Stack trace" code={row.stack_trace} language="text" /> : null}
      {row.reproducer_head_hex ? <CodeEvidence label={`Reproducer head (hex)${hexNote}`} code={row.reproducer_head_hex} language="text" /> : null}
      {row.triage_chain.length > 0 ? (
        <div style={css("display:flex;flex-direction:column;gap:var(--space-2);")}>
          <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>Triage history</h3>
          <ol style={css("margin:0;padding-left:var(--space-5);display:flex;flex-direction:column;gap:var(--space-2);font-size:var(--text-body);color:var(--text-primary);")}>
            {row.triage_chain.map((ev, i) => (
              <li key={`${ev.at}-${i}`} style={css("padding-left:var(--space-1);overflow-wrap:anywhere;")}>
                {new Date(ev.at).toLocaleString()} · {ev.actor} · {VERDICT_LABEL[ev.verdict]}
                {ev.reason ? ` · ${ev.reason}` : ""}
                {ev.notes ? ` · ${ev.notes}` : ""}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div>
        <button
          type="button"
          style={BTN_CSS}
          aria-expanded={triageOpen}
          aria-controls={triageOpen ? triageId : undefined}
          onClick={() => setTriageOpen((v) => !v)}
        >
          {triageOpen ? "Close triage" : "Triage crash…"}
        </button>
      </div>
      {triageOpen ? <div id={triageId} role="region" aria-label="Crash triage form"><CrashTriageControl row={row} /></div> : null}
    </Panel>
  );
}

interface SectionProps {
  sectionKey: SectionKey;
  label: string;
  count: number | null;
  expanded: boolean;
  onToggle: () => void;
  children: JSX.Element;
}

function Section({ sectionKey, label, count, expanded, onToggle, children }: SectionProps): JSX.Element {
  const bodyId = `fuzz-detail-${sectionKey}-body`;
  return (
    <Panel
      title={label}
      status={count !== null ? <span style={css("font-size:var(--text-meta);color:var(--text-muted);")}>{count} items</span> : undefined}
      actions={
        <button
          className="ui-button"
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          onClick={onToggle}
        >
          {expanded ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
        </button>
      }
    >
      {expanded ? <div id={bodyId} role="region" aria-label={label} style={SECTION_BODY_CSS}>{children}</div> : null}
    </Panel>
  );
}

export default function FuzzCampaignDetail({ campaignId, targetId, campaignStatus }: FuzzCampaignDetailProps): JSX.Element {
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({ telemetry: false, proposals: false, crashes: false });
  const toggle = (k: SectionKey): void => setOpen((prev) => ({ ...prev, [k]: !prev[k] }));

  const proposalsQ = useFuzzProposals(targetId);
  const crashesQ = useFuzzCrashes(campaignId);

  const proposals = proposalsQ.data ?? [];
  const crashes = crashesQ.data ?? [];

  const proposalsBody = ((): JSX.Element => {
    if (!targetId) {
      return <QueryState empty emptyTitle="No target bound" emptyText="This campaign has no target, so proposal details are unavailable." />;
    }
    if (proposalsQ.isLoading && !proposalsQ.data) return <QueryState loading />;
    return (
      <>
        {proposalsQ.isError ? <QueryState error={proposalsQ.error} onRetry={() => { void proposalsQ.refetch(); }} /> : null}
        {proposalsQ.isError && proposals.length > 0 ? <p style={css("margin:0;font-size:var(--text-body);color:var(--text-muted);")}>Showing the last loaded proposals.</p> : null}
        {!proposalsQ.isError && proposals.length === 0 ? (
          <QueryState empty emptyTitle="No proposals yet" emptyText="No fuzz proposals have been generated for this target." />
        ) : null}
        {proposals.map((p) => <ProposalCard key={p.id} row={p} targetId={targetId} />)}
      </>
    );
  })();

  const crashesBody = ((): JSX.Element => {
    if (!campaignId) {
      return <QueryState empty emptyTitle="No campaign selected" emptyText="Select a campaign to inspect its crashes." />;
    }
    if (crashesQ.isLoading && !crashesQ.data) return <QueryState loading />;
    return (
      <>
        {crashesQ.isError ? <QueryState error={crashesQ.error} onRetry={() => { void crashesQ.refetch(); }} /> : null}
        {crashesQ.isError && crashes.length > 0 ? <p style={css("margin:0;font-size:var(--text-body);color:var(--text-muted);")}>Showing the last loaded crashes.</p> : null}
        {!crashesQ.isError && crashes.length === 0 ? (
          <QueryState empty emptyTitle="No crashes recorded" emptyText="This campaign has not recorded any crashes." />
        ) : null}
        {crashes.map((c) => <CrashCard key={c.id} row={c} />)}
      </>
    );
  })();

  const proposalsCount = proposalsQ.data !== undefined ? proposals.length : null;
  const crashesCount = crashesQ.data !== undefined ? crashes.length : null;

  return (
    <div style={css("grid-column:1/-1;display:flex;flex-direction:column;gap:var(--space-3);min-width:0;font-family:var(--font-sans);")}>
      <Panel
        title="Fuzz campaign"
        eyebrow={
          <span style={css("display:flex;flex-direction:column;gap:var(--space-1);overflow-wrap:anywhere;")}>
            <code style={css("font-family:var(--font-mono);font-size:var(--text-body);")}>{campaignId || "No campaign ID"}</code>
            <span>Target: <code style={css("font-family:var(--font-mono);font-size:var(--text-body);")}>{targetId || "Not bound"}</code></span>
          </span>
        }
        status={<StatusBadge value={campaignStatus || "Unknown"} />}
        actions={
          <>
            {campaignId ? <CopyButton text={campaignId} label="Copy campaign ID" /> : null}
            {targetId ? <CopyButton text={targetId} label="Copy target ID" /> : null}
          </>
        }
      />
      <Section
        sectionKey="telemetry"
        label="Telemetry"
        count={null}
        expanded={open.telemetry}
        onToggle={() => toggle("telemetry")}
      >
        {campaignId ? (
          <FuzzTelemetryChart campaignId={campaignId} live={campaignStatus === "running"} />
        ) : (
          <QueryState empty emptyTitle="No campaign selected" emptyText="Select a campaign to inspect telemetry." />
        )}
      </Section>
      <Section
        sectionKey="proposals"
        label="Proposals"
        count={proposalsCount}
        expanded={open.proposals}
        onToggle={() => toggle("proposals")}
      >
        {proposalsBody}
      </Section>
      <Section
        sectionKey="crashes"
        label="Crashes"
        count={crashesCount}
        expanded={open.crashes}
        onToggle={() => toggle("crashes")}
      >
        {crashesBody}
      </Section>
    </div>
  );
}
