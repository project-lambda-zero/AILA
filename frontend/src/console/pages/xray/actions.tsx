import { useState, type JSX, type MouseEvent as ReactMouseEvent } from "react";

import type { Branch } from "../../../api/types";
import { css } from "../../css";
import "./xray.css";

// Shared operator-action controls for the X-Ray panes: 32px desktop controls,
// coarse-pointer targets, a two-step confirm, and matching input styling.

export type ActTone = "neutral" | "accent" | "ok" | "warn" | "err";

// Clicks never bubble: action rows sit inside clickable list items.
export function stopClick(e: ReactMouseEvent): void {
  e.stopPropagation();
}

export function ActButton({
  label,
  pendingLabel,
  onClick,
  disabled = false,
  pending = false,
  tone = "neutral",
  title,
}: {
  label: string;
  pendingLabel?: string;
  onClick: () => void;
  disabled?: boolean;
  pending?: boolean;
  tone?: ActTone;
  title?: string;
}): JSX.Element {
  const enabled = !disabled && !pending;

  return (
    <button
      type="button"
      title={title}
      disabled={!enabled}
      onClick={(e) => {
        stopClick(e);

        if (enabled) onClick();
      }}
      className={`xray-action xray-action--${tone}`}
    >
      {pending ? (pendingLabel ?? `${label}…`) : label}
    </button>
  );
}

// Destructive op: the first click arms, the second commits, cancel disarms.
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  disabled = false,
  pending = false,
  tone = "err",
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  pending?: boolean;
  tone?: ActTone;
}): JSX.Element {
  const [armed, setArmed] = useState(false);

  if (!armed || pending) {
    return <ActButton label={label} onClick={() => setArmed(true)} disabled={disabled} pending={pending} tone={tone} />;
  }

  return (
    <span style={css("display:inline-flex;gap:var(--space-1);")}>
      <ActButton
        label={confirmLabel}
        tone={tone}
        disabled={disabled}
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      />
      <ActButton label="cancel" onClick={() => setArmed(false)} />
    </span>
  );
}

export const fieldStyle = css(
  "box-sizing:border-box;min-height:var(--control-h);min-width:0;padding:0 var(--space-2);font-family:var(--font-mono);font-size:13px;line-height:1.4;color:var(--text-primary);background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:var(--radius-sm);",
);

export const actionRow = css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");

export const formLabel = css("font-size:12px;line-height:1.35;letter-spacing:0.06em;color:var(--text-muted);");

// Operator-selectable branch voices (the synthetic merge/fork voices are
// written by the engine only).
export const PERSONA_VOICES = ["halvar", "maddie", "yuki", "renzo", "noor", "wei"] as const;

// Branch option label for operator pickers: persona plus a short id.
export function branchLabel(b: Branch): string {
  return `${(b.persona_voice ?? "branch").toUpperCase()} ${b.id.slice(0, 8)}`;
}
