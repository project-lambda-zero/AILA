import type { Dispatch, JSX, SetStateAction } from "react";

import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription } from "@/components/ui/empty";
import type { Branch, Hypothesis, LedgerRow } from "../../../../api/types";
import { css } from "../../../css";
import { HypothesisDetailPanel, HypothesisListPanel } from "../hypotheses";
import { grid2, type PaneView } from "../layout";
import { Panel } from "../Panel";
import { clockTime, ledgerText } from "../parsers";
import { personaTone } from "../persona";
import { H, kLabel, kVal, kv } from "../theme";

// 2 RECORDS: LEDGER + LEDGER ENTRY + HYPOTHESES + HYPOTHESIS.
export function RecordsView({
  pv,
  branchMap,
  narrativeLedger,
  auditLedger,
  visibleLedger,
  showAudit,
  setShowAudit,
  ledgerSel,
  setLedgerSel,
  hypList,
  liveHyps,
  hypSel,
  setHypSel,
}: {
  pv: PaneView;
  branchMap: ReadonlyMap<string, Branch>;
  narrativeLedger: readonly LedgerRow[];
  auditLedger: readonly LedgerRow[];
  visibleLedger: readonly LedgerRow[];
  showAudit: boolean;
  setShowAudit: Dispatch<SetStateAction<boolean>>;
  ledgerSel: LedgerRow | null;
  setLedgerSel: (row: LedgerRow) => void;
  hypList: readonly Hypothesis[];
  liveHyps: number;
  hypSel: Hypothesis | null;
  setHypSel: (h: Hypothesis) => void;
}): JSX.Element {
  // Parents retain the selected id's original row for callback compatibility.
  // Always render the newest query object so polling cannot split list/detail state.
  const currentLedger = ledgerSel
    ? narrativeLedger.find((row) => row.id === ledgerSel.id) ?? auditLedger.find((row) => row.id === ledgerSel.id) ?? null
    : null;
  const currentHyp = hypSel ? hypList.find((hyp) => hyp.id === hypSel.id) ?? null : null;
  return (
    <div className={grid2}>
      <Panel {...pv("ledger")} title="ledger" tag="L" signature="append-only" right={
        <span style={css("display:flex;align-items:center;gap:var(--space-2);font-size:12px;color:var(--text-faint);")}>
          <span>{narrativeLedger.length} entries</span>
          {auditLedger.length > 0 ? (
            <Button
              type="button"
              variant={showAudit ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={showAudit}
              onClick={(ev) => { ev.stopPropagation(); setShowAudit((v) => !v); }}
              className="h-7 rounded-sm px-2 font-mono text-xs font-normal"
              title={showAudit ? "hide recovery / audit events" : "show recovery / audit events"}
            >{auditLedger.length} audit</Button>
          ) : null}
        </span>
      }>
        {visibleLedger.length === 0 ? (
          <Empty className="gap-0 border-0 p-4">
            <EmptyDescription>
              {auditLedger.length > 0
                ? `no narrative ledger entries yet - ${auditLedger.length} recovery/audit events hidden (use the "audit" toggle above).`
                : "no ledger entries yet - append-only."}
            </EmptyDescription>
          </Empty>
        ) : (
          visibleLedger.map((e) => {
            const who = (branchMap.get(e.author_branch_id ?? "")?.persona_voice ?? "").toUpperCase();
            const isAudit = e.kind === "recovery";
            return (
              <button
                key={e.id}
                type="button"
                aria-pressed={currentLedger?.id === e.id}
                onClick={() => setLedgerSel(e)}
                className="xray-record-button"
                style={css(`display:flex;align-items:center;gap:var(--space-2);${isAudit ? "opacity:0.55;" : ""}`)}
              >
                <span style={css("flex:0 0 auto;min-width:52px;font-size:12px;font-variant-numeric:tabular-nums;color:var(--text-faint);")}>{clockTime(e.created_at) || "\u2014"}</span>
                <span style={css(`flex:0 0 auto;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;min-width:64px;color:${e.kind === "request" ? H.lav : e.kind === "decision" ? H.mint : e.kind === "objective" ? H.amber : isAudit ? "var(--text-faint)" : H.cream};`)}>{e.intent ? e.intent.replace(/_/g, " ") : e.kind}</span>
                <span style={css(`flex:0 0 auto;min-width:50px;font-size:12px;font-weight:700;letter-spacing:0.06em;color:${who ? personaTone(who) : "var(--text-faint)"};`)}>{who || "\u2014"}</span>
                <span style={css("flex:1;min-width:0;font-size:13px;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;")}>{ledgerText(e.text)}</span>
                {e.status ? <span style={css("flex:0 0 auto;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-faint);")}>{e.status}</span> : null}
              </button>
            );
          })
        )}
      </Panel>
      <Panel {...pv("ldetail")} title="ledger entry" tag="E" signature="in plain terms">
        {currentLedger ? (
          <div style={kv}>
            <span style={kLabel}>kind</span><span style={kVal}>{currentLedger.kind}</span>
            {currentLedger.created_at ? (<><span style={kLabel}>when</span><span style={kVal}>{clockTime(currentLedger.created_at) || currentLedger.created_at}</span></>) : null}
            {currentLedger.intent ? (<><span style={kLabel}>intent</span><span style={kVal}>{currentLedger.intent.replace(/_/g, " ")}</span></>) : null}
            <span style={kLabel}>by</span><span style={css(`color:${personaTone((branchMap.get(currentLedger.author_branch_id ?? "")?.persona_voice ?? "").toUpperCase())};font-weight:700;letter-spacing:0.06em;`)}>{(branchMap.get(currentLedger.author_branch_id ?? "")?.persona_voice ?? "unknown").toUpperCase()}</span>
            {currentLedger.owner_branch_id ? (<><span style={kLabel}>owner</span><span style={kVal}>{(branchMap.get(currentLedger.owner_branch_id)?.persona_voice ?? currentLedger.owner_branch_id).toUpperCase()}</span></>) : null}
            {currentLedger.objective_key ? (<><span style={kLabel}>objective</span><span style={kVal}>{currentLedger.objective_key}</span></>) : null}
            {currentLedger.target_capability ? (<><span style={kLabel}>capability</span><span style={kVal}>{currentLedger.target_capability}</span></>) : null}
            {currentLedger.status ? (<><span style={kLabel}>status</span><span style={kVal}>{currentLedger.status}</span></>) : null}
            <span style={kLabel}>text</span><span style={kVal}>{ledgerText(currentLedger.text)}</span>
          </div>
        ) : (
          <Empty className="items-start justify-start gap-3 border-0 p-3 text-left">
            <EmptyDescription>Select an entry on the left.</EmptyDescription>
            <EmptyContent className="max-w-none items-start">
              <div style={kv}>
                <span style={kLabel}>entries</span><span style={kVal}>{narrativeLedger.length} narrative, {auditLedger.length} audit</span>
                <span style={kLabel}>kinds</span><span style={kVal}>discovery, request, decision, objective, note, recovery</span>
              </div>
            </EmptyContent>
          </Empty>
        )}
      </Panel>
      <HypothesisListPanel pane={pv("hypotheses")} hypList={hypList} liveHyps={liveHyps} selected={currentHyp} onSelect={setHypSel} />
      <HypothesisDetailPanel pane={pv("hdetail")} hyp={currentHyp} branchMap={branchMap} />
    </div>
  );
}
