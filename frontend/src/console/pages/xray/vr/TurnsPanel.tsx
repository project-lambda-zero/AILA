import type { Dispatch, JSX, SetStateAction } from "react";

import type { Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { CtlButton } from "../chrome";
import type { PaneProps } from "../layout";
import type { Persona } from "../persona";
import { TurnList } from "../TurnRow";
import { H } from "../theme";
import { PdfReportExport } from "./PdfReportExport";

const actionGroup = css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;");
const actionFeedback = css("font-size:14px;line-height:1.5;overflow-wrap:anywhere;");
const summaryGrid = css("display:grid;grid-template-columns:minmax(6rem,auto) minmax(0,1fr);gap:8px 14px;font-size:14px;line-height:1.5;align-items:start;");
const summaryLabel = css("color:var(--text-muted);overflow-wrap:anywhere;");
const summaryValue = css("color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;");

// The VR investigation control mutation (POST /vr/investigations/{id}/{action}).
export interface VrControl {
  mutate: (action: string) => void;
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  variables: string | undefined;
  data: Investigation | undefined;
}

export interface TurnsPanelProps {
  pane: PaneProps;
  inv: Investigation | undefined;
  invId: string | null;
  caseId: string;
  target: string;
  control: VrControl;
  onNarrative: () => void;
  narrativePending: boolean;
  onFavorite: () => void;
  invRunning: boolean;
  isPaused: boolean;
  messageCount: number;
  onExport: () => void;
  onReset: () => void;
  onReenqueue: () => void;
  turnGroups: readonly Message[][];
  openTurn: string | null;
  setOpenTurn: Dispatch<SetStateAction<string | null>>;
  resolvePersona: (m: Message) => Persona;
  branchCount: number;
  hypCount: number;
}

// TURNS pane: the multi-agent transcript plus the operator control row, each
// control backed by a real VR endpoint.
export function TurnsPanel({
  pane,
  inv,
  invId,
  caseId,
  target,
  control,
  onNarrative,
  narrativePending,
  onFavorite,
  invRunning,
  isPaused,
  messageCount,
  onExport,
  onReset,
  onReenqueue,
  turnGroups,
  openTurn,
  setOpenTurn,
  resolvePersona,
  branchCount,
  hypCount,
}: TurnsPanelProps): JSX.Element {
  const d = inv;
  // Truthful resume feedback: the resume endpoint reports what it actually
  // did -- restored a checkpoint ("resumed"), no checkpoint so it re-enqueued
  // fresh ("reenqueued"), or nothing could be enqueued ("noop_failed"). Keyed
  // to the most recent control action so a pause/verify/reset does not carry
  // stale resume text.
  const resumeFeedback = ((): { tone: string; text: string } | null => {
    if (control.variables !== "resume" || !control.data?.resume_action) return null;
    if (control.data.resume_action === "resumed") return { tone: H.mint, text: "Resumed from checkpoint" };
    if (control.data.resume_action === "reenqueued") return { tone: H.amber, text: "No checkpoint; re-enqueued fresh" };
    return { tone: H.acc, text: "Resume failed; nothing was enqueued" };
  })();
  const canReenqueue = Boolean(invId) && !control.isPending;
  return (
    <Panel
      {...pane}
      title="Turns"
      eyebrow="Multi-agent investigation transcript"
      status={`${turnGroups.length} turns, Newest first`}
      actions={
        <div style={actionGroup}>
          <CtlButton label={isPaused ? "Resume" : "Pause"} onClick={() => control.mutate(isPaused ? "resume" : "pause")} enabled={(invRunning || isPaused) && !control.isPending} />
          {resumeFeedback ? <span style={{ ...actionFeedback, color: resumeFeedback.tone }}>{resumeFeedback.text}</span> : null}
          <CtlButton label="Narrative" onClick={onNarrative} enabled={(d?.outcome_count ?? 0) > 0 && !narrativePending} />
          <CtlButton label="Re-verify" onClick={() => control.mutate("verify")} enabled={(d?.outcome_count ?? 0) > 0 && !control.isPending} />
          <CtlButton label="Export JSON" onClick={onExport} enabled={messageCount > 0} />
          <PdfReportExport invId={invId} caseId={caseId} />
          <CtlButton label="Reset" onClick={onReset} enabled={Boolean(invId) && !control.isPending} />
          <button
            type="button"
            onClick={onReenqueue}
            disabled={!canReenqueue}
            title="Clear all cursors, cancel queued and running tasks, then dispatch a fresh run without checkpoint resume"
            style={css(`min-height:36px;padding:4px 10px;border:1px solid color-mix(in srgb,${H.acc} 55%,transparent);border-radius:3px;background:transparent;color:${H.acc};font-family:var(--font-sans,system-ui);font-size:14px;cursor:${canReenqueue ? "pointer" : "not-allowed"};${canReenqueue ? "" : "opacity:0.55;"}`)}
          >
            Re-enqueue
          </button>
          <button
            type="button"
            onClick={onFavorite}
            aria-pressed={Boolean(d?.is_favorite)}
            title={d?.is_favorite ? "Remove from favorites" : "Add to favorites"}
            style={css(`min-height:36px;padding:4px 8px;background:transparent;border:0;color:${d?.is_favorite ? H.amber : "var(--text-muted)"};font-family:var(--font-sans,system-ui);font-size:14px;cursor:pointer;`)}
          >
            <span aria-hidden="true">{d?.is_favorite ? "★" : "☆"}</span> Favorite
          </button>
          {control.isPending ? <span style={{ ...actionFeedback, color: "var(--text-muted)" }} role="status">Working…</span> : null}
          {control.isError ? (
            <span style={{ ...actionFeedback, color: H.acc }} role="alert">
              {control.error instanceof Error ? control.error.message : "Action failed"}
            </span>
          ) : null}
          {control.isSuccess ? <span style={{ ...actionFeedback, color: H.mint }} role="status">Action applied</span> : null}
        </div>
      }
      padding="none"
    >
      {turnGroups.length === 0 ? (
        <div>
          <QueryState
            empty
            emptyTitle="No transcript recorded"
            emptyText="This investigation has no turn-by-turn transcript. Its captured summary and any ratified outcome remain available below and in the Records and Finding layouts."
          />
          <div style={css("padding:0 16px 16px;display:flex;flex-direction:column;gap:16px;")}>
            <div style={summaryGrid}>
              <span style={summaryLabel}>Case</span><span style={summaryValue}>{caseId}</span>
              <span style={summaryLabel}>Target</span><span style={{ ...summaryValue, fontSize: 16 }}>{target}</span>
              <span style={summaryLabel}>Kind</span><span style={summaryValue}>{d?.kind ?? "Unavailable"}</span>
              <span style={summaryLabel}>Status</span><span style={summaryValue}>{d?.status ?? "Unavailable"}</span>
              <span style={summaryLabel}>Strategy</span><span style={summaryValue}>{d?.strategy_family ?? "Unavailable"}</span>
              <span style={summaryLabel}>Branches</span><span style={summaryValue}>{branchCount}</span>
              <span style={summaryLabel}>Hypotheses</span><span style={summaryValue}>{hypCount}</span>
              <span style={summaryLabel}>Outcomes</span><span style={summaryValue}>{d?.outcome_count ?? 0}</span>
            </div>
            {d?.primary_outcome_verdict_head ? (
              <div style={css("border-top:1px solid var(--border-faint);padding-top:14px;display:flex;flex-direction:column;gap:10px;")}>
                <div style={css("display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:14px;")}>
                  <span style={css(`color:${H.acc};font-weight:600;`)}>{(d.primary_outcome_kind ?? "outcome").replace(/_/g, " ")}</span>
                  {d.primary_outcome_confidence ? <span style={css(`color:${H.amber};`)}>{d.primary_outcome_confidence}</span> : null}
                </div>
                <div style={css("font-family:var(--font-sans,system-ui);font-size:16px;line-height:1.6;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{d.primary_outcome_verdict_head.replace(/^#+\s*/, "")}</div>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <TurnList groups={turnGroups} openTurn={openTurn} setOpenTurn={setOpenTurn} resolvePersona={resolvePersona} showClock />
      )}
    </Panel>
  );
}
