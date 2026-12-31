import type { Dispatch, JSX, SetStateAction } from "react";
import { Star } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription } from "@/components/ui/empty";
import type { Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { ActButton } from "../actions";
import { CtlButton } from "../chrome";
import type { PaneProps } from "../layout";
import { Panel } from "../Panel";
import type { Persona } from "../persona";
import { TurnList } from "../TurnRow";
import { H, kLabel, kVal, kv } from "../theme";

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
  caseId: string;
  target: string;
  control: VrControl;
  actionsEnabled: boolean;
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
  caseId,
  target,
  control,
  actionsEnabled,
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
    if (control.data.resume_action === "resumed") return { tone: H.mint, text: "resumed from checkpoint" };
    if (control.data.resume_action === "reenqueued") return { tone: H.amber, text: "no checkpoint \u2014 re-enqueued fresh" };
    return { tone: H.err, text: "resume failed \u2014 nothing enqueued" };
  })();
  const canReenqueue = actionsEnabled && !control.isPending;
  return (
    <Panel
      {...pane}
      title="turns"
      tag="T"
      actions={
        <div style={css("flex:0 0 auto;display:flex;align-items:center;gap:var(--space-1);")}>
          <CtlButton label={isPaused ? "resume" : "pause"} onClick={() => control.mutate(isPaused ? "resume" : "pause")} enabled={actionsEnabled && (invRunning || isPaused) && !control.isPending} />
          {resumeFeedback ? <Badge variant="outline" className="h-6 rounded-sm font-mono text-[10px] font-normal uppercase" style={{ color: resumeFeedback.tone, borderColor: `color-mix(in srgb, ${resumeFeedback.tone} 40%, transparent)` }}>{resumeFeedback.text}</Badge> : null}
          <CtlButton label="narrative" onClick={onNarrative} enabled={actionsEnabled && (d?.outcome_count ?? 0) > 0 && !narrativePending} />
          <CtlButton label="re-verify" onClick={() => control.mutate("verify")} enabled={actionsEnabled && (d?.outcome_count ?? 0) > 0 && !control.isPending} />
          <CtlButton label="export" onClick={onExport} enabled={actionsEnabled && messageCount > 0} />
          <CtlButton label="reset" onClick={onReset} enabled={actionsEnabled && !control.isPending} />
          <ActButton
            label="re-enqueue"
            tone="err"
            disabled={!canReenqueue}
            title="Clear all cursors, cancel queued/running tasks, dispatch a fresh run (no checkpoint resume)"
            onClick={onReenqueue}
          />
          {control.isPending ? (
            <Badge role="status" variant="secondary" className="h-6 rounded-sm font-mono text-[10px] font-normal uppercase">working…</Badge>
          ) : null}
          {control.isError ? (
            <Alert variant="destructive" className="w-auto px-2 py-1 font-mono text-xs uppercase">
              <AlertDescription>{control.error instanceof Error ? control.error.message : "action failed"}</AlertDescription>
            </Alert>
          ) : null}
          {control.isSuccess ? (
            <Badge role="status" variant="outline" className="h-6 rounded-sm font-mono text-[10px] font-normal uppercase text-[var(--status-ok)]">action applied</Badge>
          ) : null}
        </div>
      }
      right={
        <>
          <span style={css("font-size:12px;color:var(--text-faint);")}>{turnGroups.length} turns</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={d?.is_favorite ? "unfavorite investigation" : "favorite investigation"} aria-pressed={d?.is_favorite ?? false} disabled={!actionsEnabled} onClick={onFavorite} title="toggle favorite" className={d?.is_favorite ? "size-7 text-[var(--status-warn)]" : "size-7 text-muted-foreground"}>
            <Star aria-hidden="true" fill={d?.is_favorite ? "currentColor" : "none"} />
          </Button>
          <Badge variant="outline" className="h-6 rounded-sm font-mono text-[10px] font-normal uppercase tracking-[0.1em] text-[var(--status-ok)]">live tail</Badge>
        </>
      }
    >
      {turnGroups.length === 0 ? (
        <Empty className="items-start justify-start gap-4 border-0 p-4 text-left">
          <EmptyDescription className="text-left text-sm leading-6">
            No turn-by-turn transcript was recorded for this investigation. Its summary and any ratified outcome are below; the records and finding layouts show what was captured.
          </EmptyDescription>
          <EmptyContent className="max-w-none items-start gap-4">
          <div style={kv}>
            <span style={kLabel}>case</span><span style={kVal}>{caseId}</span>
            <span style={kLabel}>target</span><span style={kVal}>{target}</span>
            <span style={kLabel}>kind</span><span style={kVal}>{d?.kind ?? "\u2014"}</span>
            <span style={kLabel}>status</span><span style={kVal}>{d?.status ?? "\u2014"}</span>
            <span style={kLabel}>strategy</span><span style={kVal}>{d?.strategy_family ?? "\u2014"}</span>
            <span style={kLabel}>branches</span><span style={kVal}>{branchCount}</span>
            <span style={kLabel}>hypotheses</span><span style={kVal}>{hypCount}</span>
            <span style={kLabel}>outcomes</span><span style={kVal}>{d?.outcome_count ?? 0}</span>
          </div>
          {d?.primary_outcome_verdict_head ? (
            <div style={css("border-top:1px solid var(--border-faint);padding-top:var(--space-3);display:flex;flex-direction:column;gap:var(--space-2);")}>
              <div style={css("display:flex;align-items:center;gap:var(--space-2);")}>
                <Badge variant="outline" className="h-5 rounded-sm font-mono text-[10px] font-normal uppercase tracking-[0.1em] text-primary">{(d.primary_outcome_kind ?? "outcome").replace(/_/g, " ")}</Badge>
                {d.primary_outcome_confidence ? <span style={css(`font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:${H.amber};`)}>{d.primary_outcome_confidence}</span> : null}
              </div>
              <div style={css("font-family:var(--font-sans,system-ui);font-size:13px;line-height:1.5;color:var(--text-primary);")}>{d.primary_outcome_verdict_head.replace(/^#+\s*/, "")}</div>
            </div>
          ) : null}
          </EmptyContent>
        </Empty>
      ) : (
        <TurnList groups={turnGroups} openTurn={openTurn} setOpenTurn={setOpenTurn} resolvePersona={resolvePersona} showClock streamId={d?.id ?? caseId} />
      )}
    </Panel>
  );
}
