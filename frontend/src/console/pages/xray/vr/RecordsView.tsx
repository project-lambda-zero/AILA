import type { Dispatch, JSX, SetStateAction } from "react";

import type { Branch, Hypothesis, LedgerRow } from "../../../../api/types";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { HypothesisDetailPanel, HypothesisListPanel } from "../hypotheses";
import { grid2, type PaneView } from "../layout";
import { clockTime, ledgerText } from "../parsers";
import { personaTone } from "../persona";
import { H } from "../theme";

const ledgerList = css("list-style:none;margin:0;padding:0;");
const ledgerButton = css("width:100%;display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;padding:10px 12px;border:0;border-bottom:1px solid var(--border-faint);background:transparent;color:var(--text-primary);text-align:left;cursor:pointer;font-family:var(--font-sans,system-ui);");
const ledgerMeta = css("flex:0 0 auto;font-size:12px;line-height:1.5;color:var(--text-faint);overflow-wrap:anywhere;");
const detailGrid = css("display:grid;grid-template-columns:minmax(6rem,auto) minmax(0,1fr);gap:8px 14px;font-size:14px;line-height:1.5;align-items:start;");
const detailLabel = css("color:var(--text-muted);overflow-wrap:anywhere;");
const detailValue = css("color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;");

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
  return (
    <div className={grid2}>
      <Panel
        {...pv("ledger")}
        title="Ledger"
        eyebrow="Append-only investigation record"
        status={`${narrativeLedger.length} narrative entries`}
        actions={auditLedger.length > 0 ? (
          <button
            type="button"
            aria-pressed={showAudit}
            onClick={() => setShowAudit((v) => !v)}
            style={css(`min-height:36px;padding:4px 9px;border-radius:3px;border:1px solid ${showAudit ? `color-mix(in srgb,${H.amber} 55%,transparent)` : "var(--border-faint)"};background:transparent;color:${showAudit ? H.amber : "var(--text-muted)"};font-size:14px;cursor:pointer;`)}
          >
            {showAudit ? "Hide audit events" : `Show ${auditLedger.length} audit events`}
          </button>
        ) : undefined}
        padding="none"
      >
        <QueryState
          empty={visibleLedger.length === 0}
          emptyTitle={auditLedger.length > 0 && !showAudit ? "No narrative entries yet" : "No ledger entries yet"}
          emptyText={auditLedger.length > 0 && !showAudit
            ? `${auditLedger.length} recovery and audit events are hidden. Use Show audit events to include them.`
            : "Narrative and audit entries will appear here as the investigation records them."}
        >
          <ul style={ledgerList}>
            {visibleLedger.map((e) => {
              const voice = branchMap.get(e.author_branch_id ?? "")?.persona_voice ?? "";
              const isAudit = e.kind === "recovery";
              const selected = ledgerSel?.id === e.id;
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => setLedgerSel(e)}
                    style={{
                      ...ledgerButton,
                      background: selected ? "color-mix(in srgb,var(--accent) 8%,transparent)" : "transparent",
                      opacity: isAudit ? 0.7 : 1,
                    }}
                  >
                    <span style={{ ...ledgerMeta, fontVariantNumeric: "tabular-nums" }}>{clockTime(e.created_at) || "Unavailable"}</span>
                    <span style={{ ...ledgerMeta, fontSize: 14, color: e.kind === "request" ? H.lav : e.kind === "decision" ? H.mint : e.kind === "objective" ? H.amber : isAudit ? "var(--text-faint)" : H.cream }}>
                      {e.intent ? e.intent.replace(/_/g, " ") : e.kind}
                    </span>
                    <span style={{ ...ledgerMeta, fontWeight: 700, color: voice ? personaTone(voice.toUpperCase()) : "var(--text-faint)" }}>{voice || "Unavailable"}</span>
                    <span style={css("flex:1 1 14rem;min-width:0;font-size:14px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{ledgerText(e.text)}</span>
                    {e.status ? <span style={{ ...ledgerMeta, fontSize: 14 }}>{e.status}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </QueryState>
      </Panel>
      <Panel {...pv("ldetail")} title="Ledger entry" eyebrow="Selected record in plain terms">
        <QueryState
          empty={!ledgerSel}
          emptyTitle="No ledger entry selected"
          emptyText="Choose an entry from the ledger to inspect its author, intent, status, and full text."
        >
          {ledgerSel ? (
            <div style={detailGrid}>
              <span style={detailLabel}>Kind</span><span style={detailValue}>{ledgerSel.kind}</span>
              {ledgerSel.created_at ? (<><span style={detailLabel}>When</span><span style={detailValue}>{clockTime(ledgerSel.created_at) || ledgerSel.created_at}</span></>) : null}
              {ledgerSel.intent ? (<><span style={detailLabel}>Intent</span><span style={detailValue}>{ledgerSel.intent.replace(/_/g, " ")}</span></>) : null}
              <span style={detailLabel}>By</span><span style={{ ...detailValue, color: personaTone((branchMap.get(ledgerSel.author_branch_id ?? "")?.persona_voice ?? "").toUpperCase()), fontWeight: 700 }}>{branchMap.get(ledgerSel.author_branch_id ?? "")?.persona_voice ?? "Unknown"}</span>
              {ledgerSel.owner_branch_id ? (<><span style={detailLabel}>Owner</span><span style={detailValue}>{branchMap.get(ledgerSel.owner_branch_id)?.persona_voice ?? ledgerSel.owner_branch_id}</span></>) : null}
              {ledgerSel.objective_key ? (<><span style={detailLabel}>Objective</span><span style={detailValue}>{ledgerSel.objective_key}</span></>) : null}
              {ledgerSel.target_capability ? (<><span style={detailLabel}>Capability</span><span style={detailValue}>{ledgerSel.target_capability}</span></>) : null}
              {ledgerSel.status ? (<><span style={detailLabel}>Status</span><span style={detailValue}>{ledgerSel.status}</span></>) : null}
              <span style={detailLabel}>Text</span><span style={{ ...detailValue, fontSize: 16 }}>{ledgerText(ledgerSel.text)}</span>
            </div>
          ) : null}
        </QueryState>
        {!ledgerSel ? (
          <div style={{ ...detailGrid, marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border-faint)" }}>
            <span style={detailLabel}>Entries</span><span style={detailValue}>{narrativeLedger.length} narrative, {auditLedger.length} audit</span>
            <span style={detailLabel}>Kinds</span><span style={detailValue}>Discovery, request, decision, objective, note, recovery</span>
          </div>
        ) : null}
      </Panel>
      <HypothesisListPanel pane={pv("hypotheses")} hypList={hypList} liveHyps={liveHyps} selected={hypSel} onSelect={setHypSel} />
      <HypothesisDetailPanel pane={pv("hdetail")} hyp={hypSel} branchMap={branchMap} />
    </div>
  );
}
