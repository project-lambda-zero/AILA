import type { JSX } from "react";

import type { Branch, Hypothesis, Message } from "../../../api/types";
import { css } from "../../css";
import { Panel } from "../../ui/Panel";
import { QueryState } from "../../ui/QueryState";
import type { PaneProps } from "./layout";
import { turnProse, turnType } from "./parsers";
import type { Persona } from "./persona";
import { hypTone, kLabel, kVal, kv, sectionProse } from "./theme";

// HYPOTHESES pane: the investigation's hypotheses, click to inspect.
export function HypothesisListPanel({
  pane,
  hypList,
  liveHyps,
  selected,
  onSelect,
}: {
  pane: PaneProps;
  hypList: readonly Hypothesis[];
  liveHyps: number;
  selected: Hypothesis | null;
  onSelect: (h: Hypothesis) => void;
}): JSX.Element {
  return (
    <Panel {...pane} title="Hypotheses" eyebrow={`${liveHyps} live`} padding="none">
      <QueryState empty={hypList.length === 0} emptyTitle="No hypotheses yet" emptyText="Live and rejected hypotheses will appear here as branches file them.">
        <ul className="xray-record-list" aria-label="Hypotheses">
          {hypList.map((hypothesis) => (
            <li key={hypothesis.id}>
              <button
                type="button"
                className="xray-record-button"
                aria-pressed={selected?.id === hypothesis.id}
                onClick={() => onSelect(hypothesis)}
              >
                <span className="xray-record-button-primary">{hypothesis.claim}</span>
                <span style={css(`flex:0 0 auto;font-size:14px;color:${hypTone(hypothesis.state)};`)}>{hypothesis.state}</span>
              </button>
            </li>
          ))}
        </ul>
      </QueryState>
    </Panel>
  );
}

// HYPOTHESIS pane: the selected hypothesis in plain terms.
export function HypothesisDetailPanel({
  pane,
  hyp,
  branchMap,
}: {
  pane: PaneProps;
  hyp: Hypothesis | null;
  branchMap: ReadonlyMap<string, Branch>;
}): JSX.Element {
  return (
    <Panel {...pane} title="Hypothesis" eyebrow="Private branch state">
      <QueryState empty={!hyp} emptyTitle="No hypothesis selected" emptyText="Choose a hypothesis to inspect its claim, evidence criteria, and branch state.">
        {hyp ? (
          <div style={kv}>
            <span style={kLabel}>State</span><span style={{ ...kVal, color: hypTone(hyp.state) }}>{hyp.state}</span>
            <span style={kLabel}>Claim</span><span style={sectionProse}>{hyp.claim}</span>
            {hyp.why_plausible ? (<><span style={kLabel}>Why plausible</span><span style={sectionProse}>{hyp.why_plausible}</span></>) : null}
            {hyp.kill_criterion ? (<><span style={kLabel}>Kill criterion</span><span style={sectionProse}>{hyp.kill_criterion}</span></>) : null}
            {hyp.rejection_reason ? (<><span style={kLabel}>Why rejected</span><span style={sectionProse}>{hyp.rejection_reason}</span></>) : null}
            {hyp.resolution_note ? (<><span style={kLabel}>Resolution</span><span style={sectionProse}>{hyp.resolution_note}</span></>) : null}
            {(() => {
              const ids = [...(hyp.live_in_branches ?? []), ...(hyp.rejected_in_branches ?? []), ...(hyp.resolved_in_branches ?? [])];
              const who = [...new Set(ids)].map((id) => branchMap.get(id)?.persona_voice ?? id).join(", ");
              return who ? (<><span style={kLabel}>Held by</span><span style={kVal}>{who}</span></>) : null;
            })()}
          </div>
        ) : null}
      </QueryState>
    </Panel>
  );
}

// Overview "records" drawer: compact hypothesis list; a click selects the
// hypothesis and jumps to the records layout.
export function HypothesisDrawerList({ hypList, onOpen }: { hypList: readonly Hypothesis[]; onOpen: (h: Hypothesis) => void }): JSX.Element {
  return (
    <QueryState empty={hypList.length === 0} emptyTitle="No hypotheses yet" emptyText="Filed hypotheses will appear here.">
      <ul className="xray-record-list" aria-label="Hypothesis shortcuts">
        {hypList.map((hypothesis) => (
          <li key={hypothesis.id}>
            <button type="button" className="xray-record-button" onClick={() => onOpen(hypothesis)}>
              <span style={css("font-size:14px;font-family:var(--font-mono);color:var(--text-muted);overflow-wrap:anywhere;")}>{hypothesis.id}</span>
              <span className="xray-record-button-primary">{hypothesis.claim}</span>
              <span style={css(`flex:0 0 auto;font-size:14px;color:${hypTone(hypothesis.state)};`)}>{hypothesis.state}</span>
            </button>
          </li>
        ))}
      </ul>
    </QueryState>
  );
}

// Overview "activity" drawer: the 50 newest messages, one line each.
export function ActivityFeed({ recentMsgs, resolvePersona }: { recentMsgs: readonly Message[]; resolvePersona: (m: Message) => Persona }): JSX.Element {
  return (
    <QueryState empty={recentMsgs.length === 0} emptyTitle="No activity yet" emptyText="Reasoning, tool calls, and outcomes will appear here.">
      <ol className="xray-record-list" aria-label="Recent investigation activity">
        {recentMsgs.slice(0, 50).map((message) => {
          const persona = resolvePersona(message);
          return (
            <li key={message.id} style={css("display:flex;align-items:flex-start;flex-wrap:wrap;gap:4px 12px;padding:8px 12px;")}>
              <span style={css(`font-size:14px;font-weight:700;color:${persona.tone};`)}>{persona.name}</span>
              <span style={sectionProse}>{turnProse(message)}</span>
              <span style={css("font-size:12px;color:var(--text-muted);")}>{turnType(message.payload_kind || "text").replace(/_/g, " ")}</span>
            </li>
          );
        })}
      </ol>
    </QueryState>
  );
}
