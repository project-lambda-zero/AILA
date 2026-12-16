import { useState, type ChangeEvent, type JSX, type KeyboardEvent } from "react";

import { css } from "../../../css";

const STEER_INTENTS = ["steering", "correction", "dismissal", "question", "outcome_selection", "branch_command"] as const;

// The operator message mutation (POST /vr/investigations/{id}/messages).
export interface SteerPost {
  mutate: (arg: { text: string; intent: string }, options: { onSuccess: () => void }) => void;
  isPending: boolean;
}

// Steering composer: context the engine sees verbatim on its next turn.
export function SteeringBar({ invId, post }: { invId: string | null; post: SteerPost }): JSX.Element {
  const [steer, setSteer] = useState("");
  const [steerIntent, setSteerIntent] = useState("steering");
  const doSteer = (): void => {
    const text = steer.trim();
    if (!text || !invId || post.isPending) return;
    post.mutate({ text, intent: steerIntent }, { onSuccess: () => setSteer("") });
  };
  const onSteerKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      doSteer();
    }
  };
  return (
    <div style={css("flex:0 0 auto;display:flex;align-items:center;gap:var(--space-2);padding:var(--space-2) var(--space-4);border-top:1px solid var(--border-soft);background:color-mix(in srgb,var(--surface-sunk) 60%,transparent);")}>
      <span style={css("font-size:12px;line-height:1.35;letter-spacing:0.12em;text-transform:uppercase;color:var(--accent-interactive);font-weight:700;")}>steering</span>
      <input aria-label="operator steering context" value={steer} onChange={(e: ChangeEvent<HTMLInputElement>) => setSteer(e.target.value)} onKeyDown={onSteerKey} placeholder="context the engine sees verbatim next turn" disabled={!invId} className="xray-steering-input" style={css("flex:1;min-width:0;background:transparent;border:1px solid transparent;border-radius:var(--radius-sm);color:var(--text-primary);font-family:var(--font-mono);")} />
      <select aria-label="operator intent" value={steerIntent} onChange={(e: ChangeEvent<HTMLSelectElement>) => setSteerIntent(e.target.value)} disabled={!invId} title="operator intent" className="xray-field" style={css("flex:0 0 auto;cursor:pointer;")}>
        {STEER_INTENTS.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
      <button type="button" onClick={doSteer} disabled={!invId || steer.trim().length === 0 || post.isPending} className="xray-action xray-action--accent xray-primary-control">send</button>
    </div>
  );
}
