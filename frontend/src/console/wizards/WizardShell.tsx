/** Shared guided-flow chrome. Consumers own values and validation; the shell
 * owns step semantics, retained-choice summaries, focus movement, and errors. */

import { useEffect, useId, useRef, useState } from "react";
import type { JSX } from "react";

import type { WizardSummaryItem, WizardShellProps } from "./types";
import "./wizard.css";

export type {
  WizardFieldIssue,
  WizardShellProps,
  WizardStepDef,
  WizardSummaryItem,
} from "./types";

export function WizardSummaryList({
  items,
  title = "Your choices",
}: {
  items: WizardSummaryItem[];
  title?: string;
}): JSX.Element {
  return (
    <section aria-label={title}>
      <h3 className="aila-wizard__summary-title">{title}</h3>
      <dl className="aila-wizard__summary-list">
        {items.map((item, index) => (
          <div key={`${item.label}-${index}`}>
            <dt>{item.label}</dt>
            <dd>{item.value === "" || item.value === null || item.value === undefined ? "—" : item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The shared field-help affordance. The note is linked to its button and the
 * button keeps a visible, keyboard-operable expanded state. */
export function FieldHelp({ text, label = "Show field help" }: { text: string; label?: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const noteId = useId();
  return (
    <span className="aila-wizard__field-help">
      <button
        type="button"
        className="aila-wizard__field-help-button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={noteId}
        title={text}
        onClick={() => setOpen((value) => !value)}
        onBlur={() => setOpen(false)}
      >
        ?
      </button>
      {open ? (
        <span id={noteId} role="note" className="aila-wizard__field-help-note">
          {text}
        </span>
      ) : null}
    </span>
  );
}

export function WizardShell(props: WizardShellProps): JSX.Element {
  const { steps, current, issues, heading, error, onRetry, summary } = props;
  const baseId = useId();
  const total = Math.max(1, steps.length);
  const index = Math.max(0, Math.min(current, total - 1));
  const step = steps[index] ?? { id: "step", title: "", purpose: "" };
  const isLast = index >= total - 1;
  const showPrimary = props.showPrimary !== false;
  const busy = props.busy === true;
  const canPrimary = issues.length === 0 && !busy;
  const canBack = index > 0 && !busy;
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const stepHeadingId = `${baseId}-step-heading`;
  const issuesId = `${baseId}-issues`;

  useEffect(() => {
    stepHeadingRef.current?.focus({ preventScroll: true });
    stepHeadingRef.current?.scrollIntoView({ block: "nearest" });
  }, [step.id]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const primaryLabel = busy
    ? "Working…"
    : isLast
      ? props.finishLabel ?? "Finish"
      : props.nextLabel ?? "Next";

  const focusField = (fieldId: string): void => {
    const field = document.getElementById(fieldId);
    if (!(field instanceof HTMLElement)) return;
    field.scrollIntoView({ block: "center", behavior: "smooth" });
    field.focus({ preventScroll: true });
  };

  return (
    <div className="aila-wizard">
      <header className="aila-wizard__header">
        {heading ? <h2 className="aila-wizard__heading">{heading}</h2> : null}
        <div className="aila-wizard__progress-line">
          <span>{`Step ${index + 1} of ${total}`}</span>
          <span>{step.title}</span>
        </div>
        <progress
          className="aila-wizard__progress"
          value={index + 1}
          max={total}
          aria-label="Wizard progress"
          aria-valuetext={`Step ${index + 1} of ${total}: ${step.title}`}
        />
        <ol className="aila-wizard__steps" aria-label="Wizard steps">
          {steps.map((item, itemIndex) => {
            const state = itemIndex < index ? "done" : itemIndex === index ? "active" : "pending";
            return (
              <li
                key={item.id}
                className="aila-wizard__step"
                data-state={state}
                aria-current={itemIndex === index ? "step" : undefined}
              >
                <span className="aila-wizard__step-marker" aria-hidden="true">
                  {state === "done" ? "✓" : itemIndex + 1}
                </span>
                <span className="aila-wizard__step-copy">
                  <span className="aila-wizard__step-title">{item.title}</span>
                  <span className="aila-wizard__step-state">
                    {state === "done" ? "Completed" : state === "active" ? "Current step" : `Step ${itemIndex + 1}`}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        {step.purpose ? <p className="aila-wizard__purpose">{step.purpose}</p> : null}
      </header>

      <div className="aila-wizard__content">
        <section className="aila-wizard__main" aria-labelledby={stepHeadingId}>
          <h3 id={stepHeadingId} ref={stepHeadingRef} tabIndex={-1} className="aila-wizard__step-heading">
            {step.title}
          </h3>
          {issues.length > 0 ? (
            <section id={issuesId} className="aila-wizard__issues" aria-label="Fields that need attention">
              <strong>{issues.length === 1 ? "One field needs attention" : `${issues.length} fields need attention`}</strong>
              <ul>
                {issues.map((issue, issueIndex) => (
                  <li key={`${issue.fieldId ?? issue.label}-${issueIndex}`}>
                    {issue.fieldId ? (
                      <button
                        type="button"
                        className="aila-wizard__issue-link"
                        onClick={() => focusField(issue.fieldId ?? "")}
                      >
                        {`${issue.label}: ${issue.reason}`}
                      </button>
                    ) : (
                      <span>{`${issue.label}: ${issue.reason}`}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {props.children}
        </section>
        {summary && summary.length > 0 ? (
          <aside className="aila-wizard__summary">
            <WizardSummaryList items={summary} title="Earlier choices" />
          </aside>
        ) : null}
      </div>

      {error ? (
        <div ref={errorRef} role="alert" tabIndex={-1} className="aila-wizard__error">
          <span className="aila-wizard__error-text">{error}</span>
          {onRetry ? (
            <button type="button" className="aila-wizard__button" disabled={busy} onClick={onRetry}>
              {props.retryLabel ?? "Retry"}
            </button>
          ) : null}
        </div>
      ) : null}

      <footer className="aila-wizard__footer">
        {index > 0 ? (
          <button type="button" className="aila-wizard__button" disabled={!canBack} onClick={props.onBack}>
            {props.backLabel ?? "Back"}
          </button>
        ) : null}
        <span className="aila-wizard__footer-spacer" />
        {showPrimary ? (
          <button
            type="button"
            className="aila-wizard__button aila-wizard__button--primary"
            disabled={!canPrimary}
            aria-describedby={issues.length > 0 ? issuesId : undefined}
            onClick={isLast ? props.onFinish : props.onNext}
          >
            {primaryLabel}
          </button>
        ) : null}
      </footer>
    </div>
  );
}

export default WizardShell;
