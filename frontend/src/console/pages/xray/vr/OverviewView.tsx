import type { Dispatch, JSX, ReactNode, SetStateAction } from "react";

import type { Branch, Hypothesis, Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";
import { OverviewDrawers } from "../chrome";
import { ActivityFeed, HypothesisDrawerList } from "../hypotheses";
import type { OverviewDrawer } from "../layout";
import { usd } from "../parsers";
import type { Persona } from "../persona";
import type { XRayShell } from "../useXRayShell";
import { TurnsPanel, type TurnsPanelProps } from "./TurnsPanel";
import { InvestigationTargets } from "./InvestigationTargets";

const detailGrid = css("display:grid;grid-template-columns:minmax(6rem,auto) minmax(0,1fr);gap:8px 14px;padding:14px;font-size:14px;line-height:1.5;align-items:start;");
const detailLabel = css("color:var(--text-muted);overflow-wrap:anywhere;");
const detailValue = css("color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;");

// 1 OVERVIEW: the wide TURNS panel plus the brief / records / engine /
// activity drawer columns.
export function OverviewView({
  turns,
  shell,
  openDrawer,
  setOpenDrawer,
  inv,
  caseId,
  target,
  hypList,
  liveHyps,
  branchList,
  turnCount,
  promoted,
  recentMsgs,
  resolvePersona,
  onOpenHypothesis,
}: {
  turns: TurnsPanelProps;
  shell: XRayShell;
  openDrawer: string | null;
  setOpenDrawer: Dispatch<SetStateAction<string | null>>;
  inv: Investigation | undefined;
  caseId: string;
  target: string;
  hypList: readonly Hypothesis[];
  liveHyps: number;
  branchList: readonly Branch[];
  turnCount: number;
  promoted: number;
  recentMsgs: readonly Message[];
  resolvePersona: (m: Message) => Persona;
  onOpenHypothesis: (h: Hypothesis) => void;
}): JSX.Element {
  const d = inv;
  const activeBr = branchList.filter((b) => b.status === "active").length;
  const rejectedHyps = hypList.filter((h) => (h.state ?? "").toLowerCase() === "rejected").length;
  // Body of each collapsible overview drawer column.
  const drawerBody = (id: OverviewDrawer): ReactNode => {
    if (id === "brief") {
      return (
        <div style={css("padding:14px;display:flex;flex-direction:column;gap:16px;")}>
          <div>
            <div style={css("font-size:14px;font-weight:600;color:var(--accent);")}>Prompt</div>
            <QueryState empty={!target.trim()} emptyTitle="No target brief" emptyText="The investigation did not include a target prompt.">
              <p style={css("margin:6px 0 0;font-family:var(--font-sans,system-ui);font-size:16px;line-height:1.6;color:var(--text-primary);text-wrap:pretty;white-space:pre-wrap;overflow-wrap:anywhere;")}>{target}</p>
            </QueryState>
          </div>
          <div style={{ ...detailGrid, padding: 0 }}>
            <span style={detailLabel}>Case</span><span style={detailValue}>{caseId}</span>
            <span style={detailLabel}>Kind</span><span style={detailValue}>{d?.kind ?? "Unavailable"}</span>
            <span style={detailLabel}>Strategy</span><span style={detailValue}>{d?.strategy_family ?? "Unavailable"}</span>
            <span style={detailLabel}>Status</span><span style={detailValue}>{d?.status ?? "Unavailable"}</span>
            <span style={detailLabel}>Budget</span><span style={detailValue}>{usd(d?.cost_budget_usd)}</span>
            {d?.primary_outcome_verdict_head ? (<><span style={detailLabel}>Verdict</span><span style={{ ...detailValue, fontSize: 16 }}>{d.primary_outcome_verdict_head.replace(/^#+\s*/, "")}</span></>) : null}
          </div>
          {d ? <InvestigationTargets inv={d} /> : null}
        </div>
      );
    }
    if (id === "records") {
      return (
        <QueryState empty={hypList.length === 0} emptyTitle="No hypotheses recorded" emptyText="Live and rejected hypotheses will appear here as branches record them.">
          <HypothesisDrawerList hypList={hypList} onOpen={onOpenHypothesis} />
        </QueryState>
      );
    }
    if (id === "engine") {
      return (
        <div style={detailGrid}>
          <span style={detailLabel}>Loops</span><span style={detailValue}><span style={css("display:block;")}>{branchList.length} total</span><span style={css("display:block;")}>{activeBr} active</span></span>
          <span style={detailLabel}>Turns</span><span style={detailValue}>{turnCount}</span>
          <span style={detailLabel}>Hypotheses</span><span style={detailValue}><span style={css("display:block;")}>{liveHyps} live</span><span style={css("display:block;")}>{rejectedHyps} rejected</span><span style={css("display:block;")}>{hypList.length} total</span></span>
          <span style={detailLabel}>Promoted</span><span style={detailValue}>{promoted}</span>
          <span style={detailLabel}>Budget</span><span style={detailValue}>{usd(d?.cost_actual_usd)} / {usd(d?.cost_budget_usd)}</span>
          {d?.primary_outcome_kind ? (<><span style={detailLabel}>Outcome</span><span style={detailValue}><span style={css("display:block;")}>{d.primary_outcome_kind}</span>{d.primary_outcome_confidence ? <span style={css("display:block;")}>Confidence {d.primary_outcome_confidence}</span> : null}</span></>) : null}
          {d?.verifier_verdict ? (<><span style={detailLabel}>Verifier</span><span style={detailValue}><span style={css("display:block;")}>{d.verifier_verdict}</span>{d.verifier_confidence ? <span style={css("display:block;")}>Confidence {d.verifier_confidence}</span> : null}</span></>) : null}
          <span style={detailLabel}>Auto-pilot</span><span style={detailValue}>{d?.auto_pilot ? "On" : "Off"}</span>
        </div>
      );
    }
    return (
      <QueryState empty={recentMsgs.length === 0} emptyTitle="No recent activity" emptyText="Agent messages and operator actions will appear here as the investigation advances.">
        <ActivityFeed recentMsgs={recentMsgs} resolvePersona={resolvePersona} />
      </QueryState>
    );
  };
  return (
    <div className="xray-overview">
      <div className="xray-turns">
        <TurnsPanel {...turns} />
      </div>
      <OverviewDrawers shell={shell} openDrawer={openDrawer} setOpenDrawer={setOpenDrawer} renderBody={drawerBody} />
    </div>
  );
}
