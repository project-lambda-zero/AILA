import { useId, useState, type JSX } from "react";

import { useCreateVrOutcomeReview, useVrOutcomeReviews, useVrOutcomes } from "../../../../api/hooks";
import type { Branch, VrOutcome } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { QueryState } from "../../../ui/QueryState";
import { clockTime } from "../parsers";
import { ReviewThread, type ReviewVote } from "../reviews";
import { H } from "../theme";

const VR_VOTES: readonly ReviewVote[] = ["approve", "reject", "request_edit", "abstain", "not_ready"];

type OutcomeState = "draft" | "approved" | "dispatched" | "rejected";

const STATE_TONE = {
  draft: H.amber,
  approved: H.mint,
  dispatched: H.mint,
  rejected: H.acc,
} as const satisfies Record<OutcomeState, string>;

function isOutcomeState(s: string): s is OutcomeState {
  return Object.hasOwn(STATE_TONE, s);
}

function OutcomeThread({ invId, outcome, branches }: { invId: string | null; outcome: VrOutcome; branches: readonly Branch[] }): JSX.Element {
  const reviews = useVrOutcomeReviews(invId, outcome.id);
  const create = useCreateVrOutcomeReview(invId);

  return (
    <QueryState
      loading={reviews.isLoading}
      error={reviews.isError ? reviews.error : null}
      onRetry={reviews.isError ? () => void reviews.refetch() : undefined}
    >
      <ReviewThread
        reviews={reviews.data ?? []}
        loading={false}
        branches={branches}
        votes={VR_VOTES}
        pending={create.isPending}
        onSubmit={(req, done) =>
          create.mutate(
            { outcomeId: outcome.id, ...req },
            {
              onSuccess: () => {
                toast.success(`Review vote recorded: ${req.vote.replace(/_/g, " ")}`);
                done();
              },
              onError: (err) => toast.fail("Cast review vote", err),
            },
          )
        }
      />
    </QueryState>
  );
}

// Every outcome of the investigation with its quorum tally; expanding one
// shows the sibling reviews and the operator vote form.
export function OutcomeReviews({ invId, branches }: { invId: string | null; branches: readonly Branch[] }): JSX.Element {
  const outcomes = useVrOutcomes(invId);
  const [openId, setOpenId] = useState<string | null>(null);
  const reviewIdPrefix = useId();
  const list = outcomes.data ?? [];

  return (
    <div style={css("display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--border-faint);margin-top:16px;padding-top:14px;")}>
      <div style={css("font-size:14px;font-weight:600;color:var(--text-muted);")}>Outcomes and sibling review ({list.length})</div>
      <QueryState
        loading={outcomes.isLoading}
        error={outcomes.isError ? outcomes.error : null}
        empty={list.length === 0}
        emptyTitle="No outcomes recorded"
        emptyText="Outcome drafts and their sibling review tallies will appear here when the investigation emits them."
        onRetry={outcomes.isError ? () => void outcomes.refetch() : undefined}
      >
        <ul style={css("list-style:none;margin:0;padding:0;")}>
          {list.map((o) => {
            const open = openId === o.id;
            const tone = isOutcomeState(o.state) ? STATE_TONE[o.state] : H.lav;
            const threadId = `${reviewIdPrefix}-${o.id}-reviews`;

            return (
              <li key={o.id} style={css("border-bottom:1px solid var(--border-faint);")}>
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : o.id)}
                  aria-expanded={open}
                  aria-controls={threadId}
                  style={css("width:100%;min-height:40px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 0;background:transparent;border:0;cursor:pointer;font-family:var(--font-sans,system-ui);font-size:14px;line-height:1.5;color:var(--text-primary);text-align:left;")}
                >
                  <span style={css(`font-weight:600;color:${H.acc};overflow-wrap:anywhere;`)}>{o.outcome_kind.replace(/_/g, " ")}</span>
                  <span style={css(`font-size:14px;color:${tone};`)}>{o.state}</span>
                  <span style={css("font-size:14px;color:var(--text-muted);")}>Confidence: {o.confidence}</span>
                  <span style={css("flex:1;")} />
                  <span style={css("font-size:14px;color:var(--text-muted);overflow-wrap:anywhere;")}>
                    {`Approve ${o.approve_count}, Reject ${o.reject_count}, Edit ${o.request_edit_count}, Abstain ${o.abstain_count}${o.quorum_k ? `, Quorum ${o.quorum_k}` : ""}`}
                  </span>
                  <span style={css("font-size:12px;color:var(--text-faint);")}>{clockTime(o.created_at)}</span>
                </button>
                <div id={threadId} role="region" aria-label={`${o.outcome_kind.replace(/_/g, " ")} reviews`} hidden={!open} style={css("padding:8px 0 12px;border-top:1px solid var(--border-faint);")}>
                  {open ? <OutcomeThread invId={invId} outcome={o} branches={branches} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </QueryState>
    </div>
  );
}
