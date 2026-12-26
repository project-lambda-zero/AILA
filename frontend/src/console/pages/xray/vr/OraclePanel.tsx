import type { UseMutationResult } from "@tanstack/react-query";
import { useState, type JSX } from "react";

import { useLedgerDecision, type LedgerDecisionRequest, type LedgerDecisionResult } from "../../../../api/hooks";
import type { Branch, LedgerRow } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { ActButton, actionRow, branchLabel, fieldStyle } from "../actions";
import type { PaneProps } from "../layout";
import { ledgerText } from "../parsers";
import { personaTone } from "../persona";
import { H } from "../theme";

const requestList = css("list-style:none;margin:0;padding:0;");
const requestButton = css("width:100%;padding:12px;border:0;background:transparent;color:var(--text-primary);text-align:left;cursor:pointer;font-family:var(--font-sans,system-ui);");
const requestMeta = css("font-size:12px;line-height:1.5;color:var(--text-faint);overflow-wrap:anywhere;");
const requestGrid = css("margin-top:8px;display:grid;grid-template-columns:minmax(6rem,auto) minmax(0,1fr);gap:6px 12px;font-size:14px;line-height:1.5;");
const requestLabel = css("color:var(--text-muted);overflow-wrap:anywhere;");
const requestValue = css("color:var(--text-primary);overflow-wrap:anywhere;");
const fieldText = css("font-size:14px;color:var(--text-muted);");

// A record opened in the ORACLE layout's DETAIL pane.
export interface DetailItem {
  title: string;
  rows?: [string, string][];
  body?: string;
  bodyFormat?: "text" | "log";
}

interface RequestVotes {
  approvers: string[];
  rejecters: string[];
}

// Fold decision rows into the distinct approving / rejecting branches per
// request id. Any approval ratifies (the oracle's default quorum of one).
function votesByRequest(decisionRows: readonly LedgerRow[]): Map<number, RequestVotes> {
  const out = new Map<number, RequestVotes>();

  for (const d of decisionRows) {
    if (d.decision_target === null || d.decision_approved === null) continue;
    const entry = out.get(d.decision_target) ?? { approvers: [], rejecters: [] };
    const list = d.decision_approved ? entry.approvers : entry.rejecters;
    const voter = d.author_branch_id ?? "";

    if (!list.includes(voter)) list.push(voter);
    out.set(d.decision_target, entry);
  }

  return out;
}

type DecisionMutation = UseMutationResult<LedgerDecisionResult, Error, LedgerDecisionRequest>;

// Operator vote cast as one of the investigation's branches; the request
// author is excluded because a branch cannot ratify its own request.
function DecisionForm({ request, branches, decide }: { request: LedgerRow; branches: readonly Branch[]; decide: DecisionMutation }): JSX.Element {
  const voters = branches.filter((b) => b.id !== request.author_branch_id);
  const [approver, setApprover] = useState("");
  const [reason, setReason] = useState("");
  const busy = decide.isPending && decide.variables?.requestId === request.id;
  const pendingApprove = busy ? decide.variables?.approve : undefined;

  const vote = (approve: boolean): void => {
    decide.mutate(
      { requestId: request.id, approver_branch_id: approver, approve, reason: reason.trim() },
      {
        onSuccess: (res) => {
          if (!approve) toast.success(`Request #${request.id} rejected`);
          else if (res.ratified) toast.success(`Request #${request.id} ratified; the hub applies it on its next visit`);
          else toast.info(`Request #${request.id} approval recorded; quorum not reached`);
          setReason("");
        },
        onError: (err) => toast.fail(`Decide request #${request.id}`, err),
      },
    );
  };

  return (
    <div style={{ ...actionRow, marginTop: 6 }}>
      <label style={{ ...fieldText, display: "flex", flexDirection: "column", gap: 4 }}>
        Vote as
        <select value={approver} onChange={(e) => setApprover(e.target.value)} style={{ ...fieldStyle, minHeight: 40, fontSize: 14 }}>
          <option value="">Choose branch</option>
          {voters.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
        </select>
      </label>
      <label style={{ ...fieldText, flex: "1 1 12rem", display: "flex", flexDirection: "column", gap: 4 }}>
        Decision reason
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1024} placeholder="Optional context" style={{ ...fieldStyle, width: "100%", boxSizing: "border-box", minHeight: 40, fontSize: 14 }} />
      </label>
      <ActButton label="Ratify" tone="ok" disabled={!approver || decide.isPending} pending={pendingApprove === true} onClick={() => vote(true)} />
      <ActButton label="Reject" tone="warn" disabled={!approver || decide.isPending} pending={pendingApprove === false} onClick={() => vote(false)} />
    </div>
  );
}

// ORACLE pane: the ledger's governance requests (kind=request rows) with
// their recorded votes and an operator ratify / reject control.
export function OraclePanel({
  pane,
  invId,
  requestRows,
  decisionRows,
  branchMap,
  onDetail,
}: {
  pane: PaneProps;
  invId: string | null;
  requestRows: readonly LedgerRow[];
  decisionRows: readonly LedgerRow[];
  branchMap: ReadonlyMap<string, Branch>;
  onDetail: (item: DetailItem) => void;
}): JSX.Element {
  const decide = useLedgerDecision(invId);
  const votes = votesByRequest(decisionRows);
  const branches = [...branchMap.values()];

  return (
    <Panel {...pane} title="Oracle" eyebrow="Ledger coordinator" status={`${requestRows.length} requests`} padding="none">
      <QueryState empty={requestRows.length === 0} emptyTitle="No governance requests" emptyText="Branch requests will appear here when the ledger coordinator asks for an operator decision.">
        <ul style={requestList}>
          {requestRows.map((r) => {
            const author = branchMap.get(r.author_branch_id ?? "")?.persona_voice ?? "";
            const intent = (r.intent ?? "request").replace(/_/g, " ");
            const v = votes.get(r.id) ?? { approvers: [], rejecters: [] };
            const ratified = v.approvers.length > 0 || ["ratified", "applied"].includes((r.status ?? "").toLowerCase());
            const stateLabel = ratified ? "Ratified" : v.rejecters.length > 0 ? "Rejected" : (r.status ?? "Open");

            return (
              <li key={r.id} style={css("border-bottom:1px solid var(--border-faint);")}>
                <button
                  type="button"
                  aria-label={`Open request ${r.id}: ${intent}, ${stateLabel}`}
                  onClick={() => onDetail({ title: `Request #${r.id}: ${intent}`, body: ledgerText(r.text) })}
                  style={requestButton}
                >
                  <span style={css("display:flex;align-items:center;gap:10px;flex-wrap:wrap;")}>
                    <span style={requestMeta}>Request #{r.id}</span>
                    <span style={css(`font-size:14px;font-weight:600;color:${H.lav};`)}>{intent}</span>
                    <span style={css("flex:1;")} />
                    <span style={{ ...requestMeta, fontSize: 14, color: ratified ? H.mint : H.amber }}>{stateLabel}</span>
                  </span>
                  <span style={requestGrid}>
                    {author ? (<><span style={requestLabel}>Author</span><span style={{ ...requestValue, color: personaTone(author.toUpperCase()) }}>{author}</span></>) : null}
                    {r.target_capability ? (<><span style={requestLabel}>Capability</span><span style={requestValue}>{r.target_capability}</span></>) : null}
                    {r.objective_key ? (<><span style={requestLabel}>Objective</span><span style={requestValue}>{r.objective_key}</span></>) : null}
                    {v.approvers.length > 0 ? (<><span style={requestLabel}>Approved by</span><span style={{ ...requestValue, color: H.mint }}>{v.approvers.map((id) => branchMap.get(id)?.persona_voice ?? id).join(", ")}</span></>) : null}
                    {v.rejecters.length > 0 ? (<><span style={requestLabel}>Rejected by</span><span style={{ ...requestValue, color: H.amber }}>{v.rejecters.map((id) => branchMap.get(id)?.persona_voice ?? id).join(", ")}</span></>) : null}
                  </span>
                  <span style={css("display:block;margin-top:8px;font-size:16px;line-height:1.6;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{ledgerText(r.text)}</span>
                </button>
                {ratified ? null : <div style={css("padding:0 12px 12px;")}><DecisionForm request={r} branches={branches} decide={decide} /></div>}
              </li>
            );
          })}
        </ul>
      </QueryState>
    </Panel>
  );
}
