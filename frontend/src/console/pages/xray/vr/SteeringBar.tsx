import { useId, useState, type ChangeEvent, type FormEvent, type JSX } from "react";

import { css } from "../../../css";
import { H } from "../theme";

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
  const messageId = useId();
  const doSteer = (): void => {
    const text = steer.trim();
    if (!text || !invId || post.isPending) return;
    post.mutate({ text, intent: steerIntent }, { onSuccess: () => setSteer("") });
  };
  return (
    <form
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        doSteer();
      }}
      style={css("flex:0 0 auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 14px;border-top:1px solid var(--border-soft);background:color-mix(in srgb,var(--surface-sunk) 60%,transparent);")}
    >
      <label htmlFor={messageId} style={css(`font-size:14px;color:${H.acc};font-weight:700;`)}>Steering</label>
      <input
        id={messageId}
        value={steer}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setSteer(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.shiftKey) e.preventDefault();
        }}
        placeholder="Context the engine sees verbatim next turn"
        disabled={!invId}
        style={css("flex:1 1 16rem;min-width:0;min-height:40px;background:transparent;border:0;color:var(--text-primary);font-family:var(--font-sans,system-ui);font-size:14px;line-height:1.5;")}
      />
      <label style={css("display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--text-muted);")}>
        Operator intent
        <select
          value={steerIntent}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => setSteerIntent(e.target.value)}
          disabled={!invId}
          style={css("flex:0 1 auto;min-height:40px;max-width:100%;background:var(--surface-chrome);border:1px solid var(--border-soft);border-radius:3px;color:var(--text-primary);font-family:var(--font-sans,system-ui);font-size:14px;padding:4px 8px;cursor:pointer;")}
        >
          {STEER_INTENTS.map((intent) => (
            <option key={intent} value={intent}>{intent.replace(/_/g, " ")}</option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        disabled={!invId || steer.trim().length === 0 || post.isPending}
        style={css(`flex:0 0 auto;min-height:40px;padding:0 16px;font-family:var(--font-sans,system-ui);font-size:14px;font-weight:600;color:var(--text-on-accent);background:var(--accent);border:1px solid var(--accent);border-radius:3px;cursor:pointer;${!invId || steer.trim().length === 0 || post.isPending ? "opacity:0.45;cursor:not-allowed;" : ""}`)}
      >
        {post.isPending ? "Sending…" : "Send steering"}
      </button>
    </form>
  );
}
