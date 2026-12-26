/** The DataPage action modals: the pre-flight collection form (PageAction
 * `fields`) and the one-shot reveal modal (PageAction `reveal`). */

import { useId, useState } from "react";
import type { ChangeEvent, JSX } from "react";

import { css } from "../../css";
import { Dialog } from "../../ui/Dialog";
import { revealEntries } from "./rows";
import {
  ACTION_INPUT,
  actionErrBox,
  actionGhostBtn,
  actionLabel,
  actionPrimaryBtn,
} from "./styles";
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

export function ActionModals(props: ActionModalsProps): JSX.Element {
  const { actionForm, actionVals, setActionVals, actionErr, visibleFields, onSubmit, onCancel, actionPending, reveal, onRevealClose } = props;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const formId = useId();
  const copyReveal = (key: string, value: string): void => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
  };

  return (
    <>
      {actionForm ? (
        <Dialog
          title={actionForm.action.label}
          onClose={onCancel}
          footer={
            <>
              <button type="button" onClick={onCancel} style={actionGhostBtn}>Cancel</button>
              <button type="submit" form={formId} disabled={actionPending} style={actionPrimaryBtn}>
                {actionPending ? "Working…" : actionForm.action.label}
              </button>
            </>
          }
        >
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit();
            }}
            style={css("display:flex;flex-direction:column;gap:12px;")}
          >
            {visibleFields(actionForm.action).map((field) => (
              <label key={field.name} style={actionLabel}>
                <span>{field.label}{field.required ? " *" : ""}</span>
                {field.type === "textarea" ? (
                  <textarea
                    value={actionVals[field.name] ?? ""}
                    placeholder={field.placeholder}
                    onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setActionVals({ ...actionVals, [field.name]: event.target.value })}
                    style={css(ACTION_INPUT + "min-height:80px;resize:vertical;")}
                  />
                ) : field.type === "select" ? (
                  <select
                    value={actionVals[field.name] ?? ""}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) => setActionVals({ ...actionVals, [field.name]: event.target.value })}
                    style={css(ACTION_INPUT + "cursor:pointer;")}
                  >
                    <option value="">{field.placeholder ?? "Select…"}</option>
                    {(field.options ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                ) : (
                  <input
                    type={field.type === "number" ? "number" : "text"}
                    value={actionVals[field.name] ?? ""}
                    placeholder={field.type === "tags" ? (field.placeholder ?? "Comma or space separated") : field.placeholder}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setActionVals({ ...actionVals, [field.name]: event.target.value })}
                    style={css(ACTION_INPUT)}
                  />
                )}
              </label>
            ))}
            {actionErr ? <div role="alert" style={actionErrBox}>{actionErr}</div> : null}
          </form>
        </Dialog>
      ) : null}
      {reveal ? (
        <Dialog
          title={reveal.action.reveal?.title ?? reveal.action.label}
          onClose={onRevealClose}
          footer={<button type="button" onClick={onRevealClose} style={actionPrimaryBtn}>Done</button>}
        >
          <div style={css("display:flex;flex-direction:column;gap:12px;")}>
            {reveal.action.reveal?.note ? (
              <p style={css("margin:0;font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--status-ok);")}>
                {reveal.action.reveal.note}
              </p>
            ) : null}
            {revealEntries(reveal.action, reveal.payload).map(([key, value]) => (
              <div key={key} style={css("display:flex;flex-direction:column;gap:4px;")}>
                <span style={css("font-family:var(--font-sans);font-size:var(--text-meta,12px);color:var(--text-faint);")}>{key.replace(/_/g, " ")}</span>
                <div style={css("display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;")}>
                  <code style={css("flex:1 1 240px;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap;background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;padding:8px 10px;font-family:var(--font-mono);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--text-primary);")}>
                    {value}
                  </code>
                  <button type="button" onClick={() => copyReveal(key, value)} style={actionGhostBtn}>
                    {copiedKey === key ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
