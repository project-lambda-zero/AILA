/** Shared wizard-system types.
 *
 * `WizardShell` (WizardShell.tsx) is the one guided-flow chrome every
 * chat-reachable wizard renders inside -- IntakeWizard, ScanWizard, SystemForm,
 * UploadForm, and any wizard a sibling spec adds. It owns the `step N of M`
 * strip, the invalid-field summary that blocks Next, the Back / Next / Finish
 * controls, the stock progress bar, and the inline backend-error + Retry row.
 * Consumers own the per-step body, declare the step list, and compute the
 * current step's field issues.
 *
 * The catalog (`WizardDef`, registry.ts) is the single source both the chat
 * `+ open wizard` picker and confirmed generic wizard operation bindings
 * resolve through, so the chat can never offer a wizard that has no working
 * implementation. */

import type { ReactNode } from "react";

/** One named step. `title` is a short verb phrase; `purpose` is a one-sentence
 * description rendered beneath the step strip. */
export interface WizardStepDef {
  id: string;
  title: string;
  purpose: string;
}

/** One invalid field on the current step. Both fields render in the disabled-
 * Next summary so the operator sees exactly what blocks advancing. */
export interface WizardFieldIssue {
  /** Human-readable field label, e.g. "Analyzer machine". */
  label: string;
  /** Why it is invalid and how to correct it. */
  reason: string;
  /** Optional DOM id for the source control. The shell's issue summary moves
   * focus to this control; the control should reference `${fieldId}-error`. */
  fieldId?: string;
}

/** A retained choice shown beside the current step and in final reviews. */
export interface WizardSummaryItem {
  label: string;
  value: ReactNode;
}

export interface WizardShellProps {
  /** Optional flow name rendered above the step strip. */
  heading?: string;
  /** The ordered step list; drives the `step N of M` strip + progress. */
  steps: WizardStepDef[];
  /** 0-based index of the active step. */
  current: number;
  /** Issues on the CURRENT step. Empty => primary control enabled; non-empty
   * => primary disabled AND the inline summary lists each issue by label +
   * reason (no silent disables). */
  issues: WizardFieldIssue[];
  /** Back handler; the control is disabled on the first step. */
  onBack: () => void;
  /** Advance to the next step (every step but the last). */
  onNext: () => void;
  /** Primary action on the last step. */
  onFinish: () => void;
  /** Override the primary / back / cancel control labels. */
  nextLabel?: string;
  finishLabel?: string;
  backLabel?: string;
  cancelLabel?: string;
  /** Optional cancellation action. When supplied, Cancel is available on
   * every step and remains disabled during in-flight work. */
  onCancel?: () => void;
  /** In-flight backend/mutation work: disables the primary control and shows a
   * pending label. */
  busy?: boolean;
  /** Whether dismissal would discard edits. Dirty cancellation opens a shared
   * confirmation; pristine cancellation calls onCancel immediately. */
  dirty?: boolean;
  /** Explicit styling hook for consumers; never rely on WizardShell's internal
   * child positions. */
  className?: string;
  /** Inline backend-error message for the current step; rendered above the
   * footer with a Retry control when `onRetry` is supplied. The wizard stays
   * on the current step -- it never throws the operator back to step one. */
  error?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  /** Choices from earlier steps. The shell keeps these visible beside the
   * active step; consumers retain ownership of the underlying form state. */
  summary?: WizardSummaryItem[];
  /** Hide the primary (Next/Finish) control; used by terminal progress steps
   * that own no advance. Back still renders when applicable. Default true. */
  showPrimary?: boolean;
  /** The current step body. */
  children: ReactNode;
}

/** How the host opens a wizard. `intake` routes through App's IntakeWizard
 * window host (module-aware); `page` opens a registered page window via
 * openNamedPage. Both mount inside <ConsoleWindow>. */
export type WizardOpen =
  | { kind: "intake" }
  | { kind: "page"; moduleKey: string; section: string };

/** A wizard the chat picker + dante can open. `module` scopes the picker;
 * `id` is the stable handle dante references. Every def MUST resolve to a
 * surface that exists end-to-end. */
export interface WizardCapabilities {
  /** JWT admin without a team scope; backend authorization remains authoritative. */
  platformAdmin: boolean;
}

export interface WizardDef {
  id: string;
  module: string;
  label: string;
  purpose: string;
  open: WizardOpen;
  /** Hide/deny this entry for callers without platform-admin capability. */
  platformAdmin?: boolean;
}
