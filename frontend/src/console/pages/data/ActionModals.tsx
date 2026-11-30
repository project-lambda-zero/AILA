/** The DataPage action modals: the pre-flight collection form (PageAction
 * `fields`) and the one-shot reveal modal (PageAction `reveal`). */

import { useId, useRef, useState } from "react";
import type { ChangeEvent, JSX } from "react";

import { StructuredData } from "../../StructuredData";
import { useDialogFocus } from "../../useDialogFocus";
import { revealEntries } from "./rows";
import type { ActionField, DataRow, PageAction } from "./types";

export interface ActionFormState {
  action: PageAction;
  row: DataRow | null;
}

export interface RevealState {
  action: PageAction;
  payload: unknown;
}

export interface ActionModalsProps {
  actionForm: ActionFormState | null;
  actionVals: Record<string, string>;
  setActionVals: (vals: Record<string, string>) => void;
  actionErr: string | null;
  visibleFields: (a: PageAction) => ActionField[];
  onSubmit: () => void;
  onCancel: () => void;
  actionPending: boolean;
  reveal: RevealState | null;
  onRevealClose: () => void;
}

interface RevealCopyState {
  copied: boolean;
  error: string | null;
}

const COPY_FAILURE = "Copy failed. Select and copy the value manually.";

export function ActionModals(props: ActionModalsProps): JSX.Element {
  const { actionForm, actionVals, setActionVals, actionErr, visibleFields, onSubmit, onCancel, actionPending, reveal, onRevealClose } = props;
  const [copyStates, setCopyStates] = useState<Record<string, RevealCopyState>>({});
  const actionTitleId = useId();
  const revealTitleId = useId();
  const revealCloseRef = useRef<HTMLButtonElement>(null);
  const closeReveal = (): void => {
    setCopyStates({});
    onRevealClose();
  };
  const actionDialogRef = useDialogFocus<HTMLFormElement>({
    active: actionForm !== null,
    onEscape: onCancel,
    escapeDisabled: actionPending,
  });
  const revealDialogRef = useDialogFocus<HTMLDivElement>({
    active: reveal !== null,
    onEscape: closeReveal,
    initialFocusRef: revealCloseRef,
  });
  const copyReveal = async (field: string, value: string): Promise<void> => {
    setCopyStates((current) => ({
      ...current,
      [field]: { copied: current[field]?.copied ?? false, error: null },
    }));
    if (!navigator.clipboard) {
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: false, error: COPY_FAILURE },
      }));
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: true, error: null },
      }));
    } catch {
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: false, error: COPY_FAILURE },
      }));
    }
  };

  return (
    <>
      {actionForm ? (
        <div
          className="data-action-modal-scrim data-action-modal-scrim--action"
          onClick={() => {
            if (!actionPending) onCancel();
          }}
        >
          <form
            ref={actionDialogRef}
            className="data-action-modal-card data-action-modal-card--action"
            role="dialog"
            aria-modal="true"
            aria-labelledby={actionTitleId}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit();
            }}
          >
            <div id={actionTitleId} className="data-action-modal-title">{actionForm.action.label}</div>
            {visibleFields(actionForm.action).map((f) => (
              <label key={f.name} className="data-action-modal-field">
                <span>
                  {f.label}
                  {f.required ? " *" : ""}
                </span>
                {f.type === "textarea" ? (
                  <textarea
                    className="data-action-modal-input data-action-modal-textarea"
                    value={actionVals[f.name] ?? ""}
                    placeholder={f.placeholder}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setActionVals({ ...actionVals, [f.name]: e.target.value })}
                  />
                ) : f.type === "select" ? (
                  <select
                    className="data-action-modal-input data-action-modal-select"
                    value={actionVals[f.name] ?? ""}
                    onChange={(e: ChangeEvent<HTMLSelectElement>) => setActionVals({ ...actionVals, [f.name]: e.target.value })}
                  >
                    <option value="">{f.placeholder ?? "select…"}</option>
                    {(f.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="data-action-modal-input"
                    type={f.type === "number" ? "number" : "text"}
                    value={actionVals[f.name] ?? ""}
                    placeholder={f.type === "tags" ? (f.placeholder ?? "comma or space separated") : f.placeholder}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setActionVals({ ...actionVals, [f.name]: e.target.value })}
                  />
                )}
              </label>
            ))}
            {actionErr ? <div role="alert" className="data-action-modal-error">{actionErr}</div> : null}
            <div className="data-action-modal-actions">
              <button type="button" className="button-ghost data-action-modal-button" onClick={onCancel}>
                cancel
              </button>
              <button type="submit" className="button-primary data-action-modal-button" disabled={actionPending}>
                {actionForm.action.label}
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {reveal ? (
        <div className="data-action-modal-scrim data-action-modal-scrim--reveal" onClick={closeReveal}>
          <div
            ref={revealDialogRef}
            className="data-action-modal-card data-action-modal-card--reveal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={revealTitleId}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div id={revealTitleId} className="data-action-modal-title">{reveal.action.reveal?.title ?? reveal.action.label}</div>
            {reveal.action.reveal?.note ? (
              <div className="data-action-modal-reveal-note">
                {reveal.action.reveal.note}
              </div>
            ) : null}
            {revealEntries(reveal.action, reveal.payload).map(([k, v]) => (
              <div key={k} className="data-action-modal-reveal-entry">
                <span className="data-action-modal-reveal-label">
                  {k}
                </span>
                <div className="data-action-modal-reveal-row">
                  <div className="data-action-modal-reveal-value">
                    <StructuredData label={k} value={v} />
                  </div>
                  <button
                    type="button"
                    className="button-ghost data-action-modal-button"
                    aria-label={`copy ${k}`}
                    onClick={() => void copyReveal(k, typeof v === "string" ? v : JSON.stringify(v) ?? "")}
                  >
                    {copyStates[k]?.copied ? "copied" : "copy"}
                  </button>
                </div>
                {copyStates[k]?.error ? (
                  <div role="alert" className="data-action-modal-error">{copyStates[k]?.error}</div>
                ) : null}
              </div>
            ))}
            <div className="data-action-modal-actions">
              <button ref={revealCloseRef} type="button" className="button-primary data-action-modal-button" onClick={closeReveal}>
                done
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
