import { useState, type JSX } from "react";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useCreateVrOutcomeReview, useVrOutcomeReviews, useVrOutcomes } from "../../../../api/hooks";
import type { Branch, VrOutcome } from "../../../../api/types";
import { toast } from "../../../toast";
import { clockTime } from "../parsers";
import { ReviewThread, type ReviewVote } from "../reviews";
import { H } from "../theme";

const VR_VOTES: readonly ReviewVote[] = ["approve", "reject", "request_edit", "abstain", "not_ready"];

type OutcomeState = "draft" | "approved" | "dispatched" | "rejected";

const STATE_TONE = {
  draft: H.amber,
  approved: H.mint,
  dispatched: H.mint,
  rejected: H.err,
} as const satisfies Record<OutcomeState, string>;

function isOutcomeState(s: string): s is OutcomeState {
  return Object.hasOwn(STATE_TONE, s);
}

function textField(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

function outcomeTitle(outcome: VrOutcome): string {
  const payload = outcome.payload ?? {};
  const explicit = textField(payload.title) || textField(payload.claim);
  if (explicit) return explicit;
  return textField(payload.answer).split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

function ledgerReviewState(outcome: VrOutcome): string {
  const payload = outcome.payload ?? {};
  return payload.ledger_discovery_id === undefined || payload.ledger_discovery_id === null
    ? ""
    : textField(payload.review_state);
}

function OutcomeThread({ invId, outcome, branches }: { invId: string | null; outcome: VrOutcome; branches: readonly Branch[] }): JSX.Element {
  const reviews = useVrOutcomeReviews(invId, outcome.id);
  const create = useCreateVrOutcomeReview(invId);

  return (
    <ReviewThread
      reviews={reviews.data ?? []}
      loading={reviews.isLoading}
      branches={branches}
      votes={VR_VOTES}
      pending={create.isPending}
      onSubmit={(req, done) =>
        create.mutate(
          { outcomeId: outcome.id, ...req },
          {
            onSuccess: () => {
              toast.success(`${req.vote.replace(/_/g, " ")} vote recorded`);
              done();
            },
            onError: (err) => toast.fail("cast review vote", err),
          },
        )
      }
    />
  );
}

// Every outcome of the investigation with its quorum tally; expanding one
// shows the sibling reviews and the operator vote form.
export function OutcomeReviews({ invId, branches }: { invId: string | null; branches: readonly Branch[] }): JSX.Element {
  const outcomes = useVrOutcomes(invId);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = outcomes.data ?? [];

  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
      <div className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">outcomes · sibling review ({list.length})</div>
      {outcomes.isLoading ? <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> loading outcomes…</div> : null}
      {outcomes.isError ? <Alert variant="destructive"><AlertDescription>outcomes unavailable</AlertDescription></Alert> : null}
      {!outcomes.isLoading && !outcomes.isError && list.length === 0 ? <Empty className="gap-0 border-0 p-3"><EmptyDescription>no outcomes emitted yet.</EmptyDescription></Empty> : null}
      <Accordion value={openId ? [openId] : []} onValueChange={(next) => setOpenId(next[0] ?? null)} className="gap-2">
        {list.map((o) => {
          const tone = isOutcomeState(o.state) ? STATE_TONE[o.state] : H.lav;
          const title = outcomeTitle(o);
          const reviewState = ledgerReviewState(o);

          return (
            <AccordionItem key={o.id} value={o.id} className="rounded-md border border-border">
              <AccordionTrigger className="min-h-10 flex-wrap gap-2 rounded-md px-3 py-2 font-mono text-xs font-normal hover:no-underline">
                <Badge variant="outline" className="h-5 rounded-sm px-1.5 font-mono text-[10px] font-normal uppercase text-primary">{o.outcome_kind.replace(/_/g, " ")}</Badge>
                <Badge variant="outline" className="h-5 rounded-sm px-1.5 font-mono text-[10px] font-normal uppercase" style={{ color: tone, borderColor: `color-mix(in srgb, ${tone} 40%, transparent)` }}>{o.state}</Badge>
                <span className="text-muted-foreground">{o.confidence}</span>
                {reviewState ? <Badge variant="outline" className="h-5 rounded-sm px-1.5 font-mono text-[10px] font-normal" style={{ color: reviewState === "confirmed" ? H.mint : H.amber }}>{reviewState}</Badge> : null}
                {title ? <span title={title} className="min-w-40 flex-1 break-words text-left text-foreground">{title}</span> : <span className="flex-1" />}
                <span className="text-muted-foreground">{`✓${o.approve_count} ✗${o.reject_count} ~${o.request_edit_count} ·${o.abstain_count}${o.quorum_k ? ` / k=${o.quorum_k}` : ""}`}</span>
                <span className="text-muted-foreground/70">{clockTime(o.created_at)}</span>
              </AccordionTrigger>
              <AccordionContent className="border-t border-border/60 px-2 pt-2">
                <OutcomeThread invId={invId} outcome={o} branches={branches} />
              </AccordionContent>
            </AccordionItem>
          );
        })}
      </Accordion>
    </div>
  );
}
