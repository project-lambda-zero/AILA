import type { UseMutationResult } from "@tanstack/react-query";
import { useState, type JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLedgerDecision, type LedgerDecisionRequest, type LedgerDecisionResult } from "../../../../api/hooks";
import type { Branch, LedgerRow } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { ActButton, actionRow, branchLabel, formLabel, stopClick } from "../actions";
import type { PaneProps } from "../layout";
import { Panel } from "../Panel";
import { ledgerText } from "../parsers";
import { personaTone } from "../persona";
import { H } from "../theme";

// A record opened in the ORACLE layout's DETAIL pane.
export interface DetailItem {
  title: string;
  rows?: [string, string][];
  body?: string;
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
  const approverItems = [
    { value: "", label: "choose branch" },
    ...voters.map((b) => ({ value: b.id, label: branchLabel(b) })),
  ];
  const [approver, setApprover] = useState("");
  const [reason, setReason] = useState("");
  const busy = decide.isPending && decide.variables?.requestId === request.id;
  const pendingApprove = busy ? decide.variables?.approve : undefined;

  const vote = (approve: boolean): void => {
    decide.mutate(
      { requestId: request.id, approver_branch_id: approver, approve, reason: reason.trim() },
      {
        onSuccess: (res) => {
          if (!approve) toast.success(`req #${request.id} rejected`);
          else if (res.ratified) toast.success(`req #${request.id} ratified; the hub applies it on its next visit`);
          else toast.info(`req #${request.id} approval recorded; quorum not reached`);
          setReason("");
        },
        onError: (err) => toast.fail(`decide req #${request.id}`, err),
      },
    );
  };

  return (
    <div onClick={stopClick} style={{ ...actionRow, marginTop: "var(--space-2)" }}>
      <span style={formLabel}>vote as</span>
      <Field className="w-auto min-w-40">
        <Select items={approverItems} value={approver} onValueChange={(next) => setApprover(next ?? "")}>
          <SelectTrigger aria-label="approver branch" size="sm" className="w-full font-mono text-xs"><SelectValue placeholder="choose branch" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="">choose branch</SelectItem>
            {voters.map((b) => <SelectItem key={b.id} value={b.id}>{branchLabel(b)}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field className="min-w-0 flex-[1_1_120px]">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1024} placeholder="reason" aria-label="decision reason" className="h-8 min-h-8 w-full font-mono text-xs" />
      </Field>
      <ActButton label="ratify" tone="ok" disabled={!approver || decide.isPending} pending={pendingApprove === true} onClick={() => vote(true)} />
      <ActButton label="reject" tone="err" disabled={!approver || decide.isPending} pending={pendingApprove === false} onClick={() => vote(false)} />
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
  const voterName = (id: string): string => (branchMap.get(id)?.persona_voice ?? id.slice(0, 8)).toUpperCase();

  return (
    <Panel {...pane} title="oracle" tag="R" signature="ledger coordinator" right={<span style={css("font-size:12px;color:var(--text-faint);")}>{requestRows.length}</span>}>
      {requestRows.length === 0 ? (
        <Empty className="gap-0 border-0 p-4"><EmptyDescription>no governance requests filed.</EmptyDescription></Empty>
      ) : (
        requestRows.map((r) => {
          const author = (branchMap.get(r.author_branch_id ?? "")?.persona_voice ?? "").toUpperCase();
          const intent = (r.intent ?? "request").replace(/_/g, " ").toUpperCase();
          const v = votes.get(r.id) ?? { approvers: [], rejecters: [] };
          const ratified = v.approvers.length > 0 || ["ratified", "applied"].includes((r.status ?? "").toLowerCase());
          const stateLabel = ratified ? "ratified" : v.rejecters.length > 0 ? "rejected" : (r.status ?? "open");

          return (
            <div key={r.id} style={css("padding:var(--space-2) var(--space-3);border-bottom:1px solid var(--border-faint);")}>
              <button
                type="button"
                aria-label={`Open request ${r.id}: ${(r.intent ?? "request").replace(/_/g, " ")}, ${stateLabel.charAt(0).toUpperCase()}${stateLabel.slice(1)}`}
                onClick={() => onDetail({ title: `req #${r.id} · ${intent}`, body: ledgerText(r.text) })}
                className="xray-record-button"
                style={css("display:block;padding:0;color:inherit;")}
              >
                <span style={css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;")}>
                  <span style={css("font-size:12px;color:var(--text-faint);")}>req #{r.id}</span>
                  <Badge variant="outline" className="h-5 rounded-sm font-mono text-[10px] font-normal uppercase tracking-[0.1em] text-[var(--status-info)]">{intent}</Badge>
                  <span style={css("flex:1;")} />
                  <Badge variant={stateLabel === "rejected" ? "destructive" : "outline"} className="h-5 rounded-sm font-mono text-[10px] font-normal uppercase" style={{ color: ratified ? H.mint : stateLabel === "rejected" ? H.err : H.amber }}>{stateLabel}</Badge>
                </span>
                <span style={css("margin-top:var(--space-1);display:grid;grid-template-columns:auto 1fr;gap:var(--space-1) var(--space-3);font-size:13px;")}>
                  {author ? (<><span style={css("font-size:12px;color:var(--text-faint);")}>author</span><span style={css(`color:${personaTone(author)};`)}>{author}</span></>) : null}
                  {r.target_capability ? (<><span style={css("font-size:12px;color:var(--text-faint);")}>capability</span><span style={css("color:var(--text-primary);")}>{r.target_capability}</span></>) : null}
                  {r.objective_key ? (<><span style={css("font-size:12px;color:var(--text-faint);")}>objective</span><span style={css("color:var(--text-primary);")}>{r.objective_key}</span></>) : null}
                  {v.approvers.length > 0 ? (<><span style={css("font-size:12px;color:var(--text-faint);")}>approved by</span><span style={css(`color:${H.mint};`)}>{v.approvers.map(voterName).join(", ")}</span></>) : null}
                  {v.rejecters.length > 0 ? (<><span style={css("font-size:12px;color:var(--text-faint);")}>rejected by</span><span style={css(`color:${H.err};`)}>{v.rejecters.map(voterName).join(", ")}</span></>) : null}
                </span>
                <span style={css("display:block;margin-top:var(--space-1);font-size:13px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;")}>{ledgerText(r.text)}</span>
              </button>
              {ratified ? null : <DecisionForm request={r} branches={branches} decide={decide} />}
            </div>
          );
        })
      )}
    </Panel>
  );
}
