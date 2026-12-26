import { useState, type JSX } from "react";

import type { Branch, OutcomeReview } from "../../../api/types";
import { css } from "../../css";
import { QueryState } from "../../ui/QueryState";
import { ActButton, actionRow, branchLabel, fieldStyle, formLabel, stopClick } from "./actions";
import { clockTime } from "./parsers";
import { personaTone } from "./persona";
import { H } from "./theme";

export type ReviewVote = "approve" | "reject" | "request_edit" | "abstain" | "not_ready";

const VOTE_TONE = {
  approve: H.mint,
  reject: H.acc,
  request_edit: H.amber,
  abstain: H.lav,
  not_ready: H.cream,
} as const satisfies Record<ReviewVote, string>;

function isReviewVote(v: string): v is ReviewVote {
  return Object.hasOwn(VOTE_TONE, v);
}

export interface ReviewSubmit {
  reviewer_branch_id: string;
  vote: ReviewVote;
  comment: string;
}

// Sibling reviews on one outcome plus an operator vote cast on behalf of a
// chosen branch (the backend records it as that branch's review, replacing
// any prior vote from the same branch).
export function ReviewThread({
  reviews,
  loading,
  branches,
  votes,
  pending,
  onSubmit,
}: {
  reviews: readonly OutcomeReview[];
  loading: boolean;
  branches: readonly Branch[];
  votes: readonly ReviewVote[];
  pending: boolean;
  onSubmit: (req: ReviewSubmit, done: () => void) => void;
}): JSX.Element {
  const [reviewer, setReviewer] = useState("");
  const [vote, setVote] = useState<ReviewVote>(votes[0] ?? "approve");
  const [comment, setComment] = useState("");

  return (
    <div onClick={stopClick} style={css("display:flex;flex-direction:column;gap:6px;")}>
      <QueryState loading={loading} empty={reviews.length === 0} emptyTitle="No reviews yet" emptyText="Sibling votes and review comments will appear here.">
        <div style={css("display:flex;flex-direction:column;gap:8px;")}>
          {reviews.map((review) => {
            const persona = review.reviewer_persona;
            const tone = isReviewVote(review.vote) ? VOTE_TONE[review.vote] : "var(--text-muted)";

            return (
              <article key={review.id} style={css("display:flex;flex-direction:column;gap:4px;padding:8px;border-left:2px solid var(--border-soft);")}>
                <div style={css("display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;font-size:14px;")}>
                  <span style={css(`font-weight:700;color:${personaTone(persona)};`)}>{persona}</span>
                  <span style={css(`color:${tone};`)}>{review.vote.replace(/_/g, " ")}</span>
                  <span style={css("flex:1;")} />
                  {review.created_at ? <span style={css("font-size:12px;color:var(--text-muted);")}>{clockTime(review.created_at)}</span> : null}
                </div>
                {review.comment ? <div style={css("font-size:16px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{review.comment}</div> : null}
              </article>
            );
          })}
        </div>
      </QueryState>
      <div style={actionRow}>
        <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
          Reviewer branch
          <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} style={fieldStyle}>
            <option value="">Choose branch</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
          </select>
        </label>
        <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
          Vote
          <select value={vote} onChange={(e) => { const next = e.target.value; if (isReviewVote(next)) setVote(next); }} style={fieldStyle}>
            {votes.map((value) => <option key={value} value={value}>{value.replace(/_/g, " ")}</option>)}
          </select>
        </label>
      </div>
      <div style={actionRow}>
        <label style={{ ...formLabel, flex: "1 1 200px", display: "flex", flexDirection: "column", gap: 4 }}>
          Review comment
          <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={4096} placeholder={vote === "not_ready" ? "State the blocker" : "Add review context"} style={{ ...fieldStyle, width: "100%", boxSizing: "border-box" }} />
        </label>
        <ActButton
          label="Cast vote"
          pendingLabel="Casting…"
          tone="accent"
          disabled={!reviewer}
          pending={pending}
          onClick={() => onSubmit({ reviewer_branch_id: reviewer, vote, comment: comment.trim() }, () => setComment(""))}
        />
      </div>
    </div>
  );
}
