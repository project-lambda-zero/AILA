import { Suspense, type JSX } from "react";

import { readStr } from "../../../../api/parse";
import type { Branch, Hypothesis, Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { LazyCodeBlock } from "../LazyCode";
import { grid2, type PaneView } from "../layout";
import { turnProse } from "../parsers";
import { H } from "../theme";
import { PocPanelBody } from "./DraftPoc";
import { OutcomeReviews } from "./OutcomeReviews";

const QUORUM_PENDING_STATUSES: Record<string, true> = { created: true, pending: true, running: true, paused: true, draft: true, awaiting_review: true, review: true };

export function findingLifecycleStatus(inv: Pick<Investigation, "status" | "outcome_count"> | undefined): string {
  const status = (inv?.status ?? "").trim().toLowerCase();
  if (status === "completed") return `Completed · ${inv?.outcome_count ?? 0} outcome${inv?.outcome_count === 1 ? "" : "s"} ratified`;
  if (["failed", "cancelled", "canceled", "abandoned"].includes(status)) {
    return `${status === "canceled" ? "Cancelled" : status[0].toUpperCase() + status.slice(1)} · No quorum pending`;
  }
  if (status === "stalled") return "Stalled · Recovery required";
  if (Object.hasOwn(QUORUM_PENDING_STATUSES, status)) {
    const label = status === "awaiting_review" || status === "review" ? "Review" : status[0].toUpperCase() + status.slice(1);
    return `${label} · Awaiting quorum`;
  }
  return "Status unknown";
}

// 5 FINDING: FINDING (+ outcome reviews) + REACHABILITY + PROOF OF CONCEPT + CRASH.
export function FindingView({
  pv,
  invId,
  inv,
  branchList,
  caseId,
  outcomeMsg,
  topHyp,
  taintMsgs,
  pocMsg,
  crashMsg,
}: {
  pv: PaneView;
  invId: string | null;
  inv: Investigation | undefined;
  branchList: readonly Branch[];
  caseId: string;
  outcomeMsg: Message | undefined;
  topHyp: Hypothesis | undefined;
  taintMsgs: readonly Message[];
  pocMsg: Message | undefined;
  crashMsg: Message | undefined;
}): JSX.Element {
  const d = inv;
  // No severity field exists on the summary contract; deriving one from
  // investigation status would fabricate evidence. Show "unknown" unless
  // the primary outcome carries a confidence label.
  const answer = outcomeMsg ? readStr(outcomeMsg.payload ?? {}, "answer") : null;
  const reasoning = outcomeMsg ? readStr(outcomeMsg.payload ?? {}, "reasoning") : null;
  // verdict_head often carries only a markdown section label ("### Scope"),
  // not a usable headline. Lead with the finding's first sentence instead and
  // keep the remainder as the body.
  const cleanVh = (d?.primary_outcome_verdict_head ?? "").replace(/^#+\s*/, "").trim();
  const vhUsable = cleanVh.length > 24 && !/^(scope|analysis|summary|finding|conclusion|background|verdict)$/i.test(cleanVh);
  let headline = "";
  let bodyText = answer ?? "";
  if (vhUsable) {
    headline = cleanVh;
  } else if (answer) {
    const sentence = answer.match(/^(.{24,200}?[.!?])(\s|$)/);
    headline = sentence ? sentence[1] : answer;
    bodyText = sentence ? answer.slice(sentence[1].length).trim() : "";
  } else {
    headline = topHyp?.claim ?? "";
  }
  const hasFinding = Boolean(answer || cleanVh || topHyp);
  const crashText = crashMsg ? turnProse(crashMsg) : "";
  return (
    <div className={grid2}>
      <Panel
        {...pv("finding")}
        title="Finding"
        eyebrow="Primary outcome and sibling review"
        status={findingLifecycleStatus(d)}
      >
        {hasFinding ? (
          <div style={css("display:flex;flex-direction:column;gap:12px;")}>
            <div style={css("display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:14px;line-height:1.5;")}>
              <span style={css(`color:${H.acc};font-weight:700;`)}>{(d?.primary_outcome_kind ?? "direct_finding").replace(/_/g, " ")}</span>
              {d?.primary_outcome_confidence ? (
                <span style={css(`color:${H.amber};`)}>Confidence: {d.primary_outcome_confidence}</span>
              ) : (
                <span style={css(`color:${H.lav};`)}>Severity unknown</span>
              )}
              {d?.primary_outcome_polarity ? <span style={css("color:var(--text-muted);")}>{d.primary_outcome_polarity}</span> : null}
              <span style={css("flex:1;")} />
              <span style={css("color:var(--text-faint);overflow-wrap:anywhere;")}>{caseId}-F1</span>
            </div>
            <h3 style={css("margin:0;font-family:var(--font-sans,system-ui);font-size:20px;line-height:1.4;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{headline || "Unavailable"}</h3>
            {bodyText ? (
              <p style={css("margin:0;font-size:16px;line-height:1.65;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{bodyText}</p>
            ) : topHyp?.why_plausible ? (
              <p style={css("margin:0;font-size:16px;line-height:1.65;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{topHyp.why_plausible}</p>
            ) : null}
            {reasoning ? (
              <p style={css("margin:0;font-size:16px;line-height:1.65;color:var(--text-muted);border-top:1px solid var(--border-faint);padding-top:12px;white-space:pre-wrap;overflow-wrap:anywhere;")}>{reasoning}</p>
            ) : null}
          </div>
        ) : (
          <QueryState empty emptyTitle="No finding drafted yet" emptyText="A primary outcome or hypothesis will appear here when the investigation produces a finding." />
        )}
        <OutcomeReviews invId={invId} branches={branchList} />
      </Panel>
      <Panel {...pv("reach")} title="Reachability" eyebrow="Source to sink evidence" status={`${taintMsgs.length} chains`} padding="none">
        <QueryState empty={taintMsgs.length === 0} emptyTitle="No reachability chain recorded" emptyText="Source-to-sink evidence will appear here when a taint or reachability turn records it.">
          <ul style={css("list-style:none;margin:0;padding:0;")}>
            {taintMsgs.map((m) => {
              const p = m.payload ?? {};
              return (
                <li key={m.id} style={css("display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;padding:12px;border-bottom:1px solid var(--border-faint);font-size:14px;line-height:1.5;")}>
                  <span style={css("flex:1 1 8rem;min-width:0;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{readStr(p, "source") ?? "Unknown source"}</span>
                  <span style={css("color:var(--text-faint);")}>to</span>
                  <span style={css("flex:1 1 8rem;min-width:0;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{readStr(p, "target") ?? "Unknown target"}</span>
                </li>
              );
            })}
          </ul>
        </QueryState>
      </Panel>
      <Panel {...pv("poc")} title="Proof of concept" eyebrow="Reproduction artifact" padding="none">
        <PocPanelBody inv={inv} pocMsg={pocMsg} />
      </Panel>
      <Panel {...pv("crash")} title="Crash" eyebrow="Sanitizer and crash output" padding="none">
        <QueryState empty={!crashMsg} emptyTitle="No crash artifact captured" emptyText="Sanitizer output and crash logs will appear here when the investigation records them.">
          {crashMsg ? (
            <Suspense fallback={<pre style={css("margin:0;padding:12px;font-family:var(--font-mono);font-size:14px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{crashText}</pre>}>
              <LazyCodeBlock code={crashText} language="plaintext" />
            </Suspense>
          ) : null}
        </QueryState>
      </Panel>
    </div>
  );
}
