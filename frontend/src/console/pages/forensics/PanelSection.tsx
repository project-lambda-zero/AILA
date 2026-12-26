/** Read-only panel deliberation inside an investigation drill-down. */
import type { JSX } from "react";

import type { ForensicsPanelView } from "../../../api/forensics";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { DictPanel, Panel, StatusBadge } from "./panels";

export function PanelSection({ view }: { view: ForensicsPanelView }): JSX.Element {
  return (
    <Panel title="panel deliberation" tag={`${view.branches.length} branches · ${view.outcomes.length} outcomes`}>
      <div className="forensics-panel-content">
        <div className="forensics-branch-grid">
          {view.branches.map((branch) => (
            <Card key={branch.id} size="sm" className="forensics-card gap-2 py-2" data-testid={`panel-branch-${branch.persona_voice}`}>
              <div className="forensics-card-header">
                <strong className="forensics-body-text">{branch.persona_voice}</strong>
                <span className="forensics-panel-spacer" />
                <StatusBadge value={branch.status} />
              </div>
              <div className="forensics-metadata">{branch.turn_count} turns · {branch.id.slice(0, 8)}</div>
              {branch.closed_reason ? <div className="forensics-metadata">closed: {branch.closed_reason}</div> : null}
            </Card>
          ))}
        </div>

        <section className="forensics-card-section">
          <div className="forensics-metadata">answers and sibling review</div>
          {view.outcomes.length === 0 ? (
            <Empty className="forensics-empty-note border-0">
              <EmptyHeader><EmptyTitle>no answer submitted yet.</EmptyTitle></EmptyHeader>
            </Empty>
          ) : null}
          {view.outcomes.map((outcome) => (
            <Card key={outcome.id} size="sm" className="forensics-card gap-2 py-2" data-testid="panel-outcome">
              <div className="forensics-card-header">
                <strong className="forensics-body-text">{outcome.proposer_persona}</strong>
                <StatusBadge value={outcome.state} />
                <span className="forensics-metadata">{outcome.confidence}</span>
                <span className="forensics-panel-spacer" />
                <span className="forensics-metadata">{outcome.id.slice(0, 8)}</span>
              </div>
              <div className="forensics-body-text">{outcome.answer}</div>
              {Object.keys(outcome.provenance).length > 0 ? (
                <div><div className="forensics-metadata">provenance</div><DictPanel data={outcome.provenance} initialOpen /></div>
              ) : null}
              {outcome.contributions.length > 0 ? (
                <div className="forensics-metadata">
                  {outcome.contributions.map((contribution, index) => (
                    <div key={`${String(contribution.branch_id ?? "contribution")}-${index}`}>
                      contribution: {String(contribution.persona ?? "Not recorded")} · {String(contribution.confidence ?? "Not recorded")}
                    </div>
                  ))}
                </div>
              ) : null}
              {outcome.reviews.length > 0 ? (
                <div className="forensics-replay-list">
                  {outcome.reviews.map((review) => (
                    <div key={review.reviewer_branch_id} className="forensics-body-text forensics-review">
                      <span>{review.reviewer_persona}: </span>
                      <StatusBadge
                        value={review.vote}
                        tone={review.vote === "approve" ? "ok" : review.vote === "reject" ? "err" : "warn"}
                      />
                      {review.comment ? <span className="forensics-review-comment"> -- {review.comment}</span> : null}
                    </div>
                  ))}
                </div>
              ) : <div className="forensics-metadata">awaiting sibling votes</div>}
            </Card>
          ))}
        </section>

        <section className="forensics-card-section">
          <div className="forensics-metadata">recent branch messages</div>
          {view.messages.length === 0 ? (
            <Empty className="forensics-empty-note border-0">
              <EmptyHeader><EmptyTitle>no panel messages yet.</EmptyTitle></EmptyHeader>
            </Empty>
          ) : null}
          {view.messages.map((message) => (
            <Card key={message.id} size="sm" className="forensics-card gap-2 py-2">
              <div className="forensics-metadata">
                {message.persona_voice} · turn {message.at_turn ?? "Not recorded"} · {message.payload_kind}
                {message.action ? ` · ${message.action}` : ""}
                {message.exit_code !== null ? ` · exit ${message.exit_code}` : ""}
              </div>
              {message.text ? <div className="forensics-body-text">{message.text}</div> : null}
              {message.command ? <pre className="forensics-code-output">{message.command}</pre> : null}
              {message.stdout ? <pre className="forensics-code-output">{message.stdout}</pre> : null}
              {message.stderr ? <pre className="forensics-code-output forensics-tone-err">{message.stderr}</pre> : null}
            </Card>
          ))}
        </section>
      </div>
    </Panel>
  );
}
