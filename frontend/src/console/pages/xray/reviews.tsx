import { useState, type JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { Branch, OutcomeReview } from "../../../api/types";
import { css } from "../../css";
import { ActButton, actionRow, branchLabel, formLabel, stopClick } from "./actions";
import { clockTime } from "./parsers";
import { personaTone } from "./persona";
import { H } from "./theme";

export type ReviewVote = "approve" | "reject" | "request_edit" | "abstain" | "not_ready";

const VOTE_TONE = {
  approve: H.mint,
  reject: H.err,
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
  disabled = false,
  onSubmit,
}: {
  reviews: readonly OutcomeReview[];
  loading: boolean;
  branches: readonly Branch[];
  votes: readonly ReviewVote[];
  pending: boolean;
  disabled?: boolean;
  onSubmit: (req: ReviewSubmit, done: () => void) => void;
}): JSX.Element {
  const [reviewer, setReviewer] = useState("");
  const [vote, setVote] = useState<ReviewVote>(votes[0] ?? "approve");
  const [comment, setComment] = useState("");
  const reviewerItems = [
    { value: "", label: "choose branch" },
    ...branches.map((b) => ({ value: b.id, label: branchLabel(b) })),
  ];
  const voteItems = votes.map((value) => ({ value, label: value.replace(/_/g, " ") }));

  return (
    <div onClick={stopClick} style={css("display:flex;flex-direction:column;gap:var(--space-2);")}>
      {loading ? (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> loading reviews…</div>
      ) : reviews.length === 0 ? (
        <Empty className="gap-0 border-0 p-2"><EmptyDescription>no reviews cast yet.</EmptyDescription></Empty>
      ) : (
        reviews.map((r) => {
          const persona = r.reviewer_persona.toUpperCase();
          const tone = isReviewVote(r.vote) ? VOTE_TONE[r.vote] : "var(--text-muted)";

          return (
            <div key={r.id} style={css("display:flex;flex-direction:column;gap:var(--space-1);padding:var(--space-1) var(--space-2);border-left:2px solid var(--border-soft);")}>
              <div style={css("display:flex;align-items:center;gap:var(--space-2);font-size:12px;")}>
                <span style={css(`font-weight:700;letter-spacing:0.06em;color:${personaTone(persona)};`)}>{persona}</span>
                <Badge variant="outline" className="h-5 rounded-sm font-mono text-[10px] font-normal uppercase tracking-[0.08em]" style={{ color: tone, borderColor: `color-mix(in srgb, ${tone} 40%, transparent)` }}>{r.vote.replace(/_/g, " ")}</Badge>
                <span style={css("flex:1;")} />
                {r.created_at ? <span style={css("color:var(--text-faint);")}>{clockTime(r.created_at)}</span> : null}
              </div>
              {r.comment ? <div style={css("font-size:13px;line-height:1.5;color:var(--text-muted);white-space:pre-wrap;")}>{r.comment}</div> : null}
            </div>
          );
        })
      )}
      <div style={actionRow}>
        <span style={formLabel}>vote as</span>
        <Field className="w-auto min-w-40">
          <Select items={reviewerItems} value={reviewer} onValueChange={(next) => setReviewer(next ?? "")}>
            <SelectTrigger aria-label="reviewer branch" size="sm" className="w-full font-mono text-xs"><SelectValue placeholder="choose branch" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="">choose branch</SelectItem>
              {branches.map((b) => <SelectItem key={b.id} value={b.id}>{branchLabel(b)}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Field className="w-auto min-w-32">
          <Select items={voteItems} value={vote} onValueChange={(next) => { if (next !== null && isReviewVote(next)) setVote(next); }}>
            <SelectTrigger aria-label="review vote" size="sm" className="w-full font-mono text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {votes.map((v) => <SelectItem key={v} value={v}>{v.replace(/_/g, " ")}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div style={actionRow}>
        <Field className="min-w-0 flex-[1_1_200px]">
          <Input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={4096} placeholder={vote === "not_ready" ? "stated blocker" : "comment"} aria-label="review comment" className="h-8 min-h-8 w-full font-mono text-xs" />
        </Field>
        <ActButton
          label="cast vote"
          pendingLabel="casting…"
          tone="accent"
          disabled={disabled || !reviewer}
          pending={pending}
          onClick={() => {
            if (disabled) return;
            onSubmit({ reviewer_branch_id: reviewer, vote, comment: comment.trim() }, () => setComment(""));
          }}
        />
      </div>
    </div>
  );
}
