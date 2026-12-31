import { useState, type JSX, type MouseEvent as ReactMouseEvent } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Branch } from "../../../api/types";
import { css } from "../../css";
import "./xray.css";

// Shared operator-action controls for the X-Ray panes: compact desktop controls,
// coarse-pointer targets, modal confirmation, and matching field styling.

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
  const variant = tone === "accent" ? "default" : tone === "err" ? "destructive" : tone === "ok" ? "secondary" : "outline";

  return (
    <Button
      type="button"
      title={title}
      variant={variant}
      size="sm"
      data-tone={tone}
      disabled={!enabled}
      onClick={(e) => {
        stopClick(e);
        if (enabled) onClick();
      }}
      className={cn(
        "h-8 min-h-8 rounded-sm px-2 font-mono text-xs font-normal uppercase tracking-[0.06em]",
        tone === "ok" && "border border-[color-mix(in_srgb,var(--status-ok)_40%,var(--border))] text-[var(--status-ok)]",
        tone === "warn" && "text-[var(--status-warn)]",
      )}
    >
      {pending ? (pendingLabel ?? `${label}…`) : label}
    </Button>
  );
}

// Confirmation uses the stock modal dialog while preserving the callback API.
export function ConfirmButton({
  label,
  confirmLabel,
  description,
  onConfirm,
  disabled = false,
  pending = false,
  tone = "err",
}: {
  label: string;
  confirmLabel: string;
  description: string;
  onConfirm: () => void;
  disabled?: boolean;
  pending?: boolean;
  tone?: ActTone;
}): JSX.Element {
  const [armed, setArmed] = useState(false);
  const variant = tone === "accent" ? "default" : tone === "err" ? "destructive" : tone === "ok" ? "secondary" : "outline";

  return (
    <AlertDialog open={armed && !pending} onOpenChange={setArmed}>
      <AlertDialogTrigger
        render={<Button
          type="button"
          variant={variant}
          size="sm"
          data-tone={tone}
          disabled={disabled || pending}
          className={cn(
            "h-8 min-h-8 rounded-sm px-2 font-mono text-xs font-normal uppercase tracking-[0.06em]",
            tone === "ok" && "border border-[color-mix(in_srgb,var(--status-ok)_40%,var(--border))] text-[var(--status-ok)]",
            tone === "warn" && "text-[var(--status-warn)]",
          )}
        />}
        onClick={(e) => {
          stopClick(e);
          if (!disabled && !pending) setArmed(true);
        }}
      >
        {pending ? `${label}…` : label}
      </AlertDialogTrigger>
      <AlertDialogContent data-xray-confirm onClick={stopClick}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmLabel}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={stopClick}>cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={tone === "err" ? "destructive" : "default"}
            onClick={(e) => {
              stopClick(e);
              setArmed(false);
              onConfirm();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export const fieldStyle = css(
  "box-sizing:border-box;min-height:var(--control-h);min-width:0;padding:0 var(--space-2);font-family:var(--font-mono);font-size:13px;line-height:1.4;color:var(--foreground);background:var(--input);border:1px solid var(--border);border-radius:var(--radius-sm);",
);

export const actionRow = css("display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;");

export const formLabel = css("font-size:12px;line-height:1.35;letter-spacing:0.06em;color:var(--muted-foreground);");

// Operator-selectable branch voices (the synthetic merge/fork voices are
// written by the engine only).
export const PERSONA_VOICES = ["halvar", "maddie", "yuki", "renzo", "noor", "wei"] as const;

// Branch option label for operator pickers: persona plus a short id.
export function branchLabel(b: Branch): string {
  return `${(b.persona_voice ?? "branch").toUpperCase()} ${b.id.slice(0, 8)}`;
}
