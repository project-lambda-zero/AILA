/**
 * Typed inline form controls for the forensics project window: labelled
 * field wrapper, text/number/textarea inputs, select, checkbox, chip list,
 * radio group, and the modal FormBox with submit/cancel. Every numeric,
 * enum, text, and checkbox control lives here so forms compose without
 * ad-hoc styling.
 */
import type { ChangeEvent, JSX, KeyboardEvent, ReactNode } from "react";
import { useId, useRef, useState } from "react";

import { useDialogFocus } from "../../useDialogFocus";
import { CtlBtn } from "./panels";

/* --- typed form primitives -------------------------------------------- */

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): JSX.Element {
  return (
    <label className="forensics-field">
      <span className="forensics-field-label">{label}</span>
      {children}
      {hint ? <span className="forensics-field-hint">{hint}</span> : null}
    </label>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  onEnter?: () => void;
}): JSX.Element {
  return (
    <input
      type="text"
      value={value}
      placeholder={placeholder}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      onKeyDown={
        onEnter
          ? (e: KeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onEnter();
              }
            }
          : undefined
      }
      className="forensics-input"
    />
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
}): JSX.Element {
  return (
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n)) onChange(n);
      }}
      className="forensics-input"
    />
  );
}

export function TextArea({
  value,
  onChange,
  rows,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
}): JSX.Element {
  return (
    <textarea
      value={value}
      rows={rows ?? 4}
      placeholder={placeholder}
      onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
      className="forensics-input forensics-textarea"
    />
  );
}

export function Select<T extends string>({
  ariaLabel,
  value,
  onChange,
  options,
}: {
  ariaLabel: string;
  value: T | "";
  onChange: (v: T | "") => void;
  options: { value: T | ""; label: string }[];
}): JSX.Element {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value as T | "")}
      className="forensics-input forensics-select"
    >
      {options.map((o) => (
        <option key={String(o.value)} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}): JSX.Element {
  return (
    <label className="forensics-checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** Space-separated chip input. Backspace on empty removes the last chip. */
export function ChipInput({
  values,
  onChange,
  placeholder,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
}): JSX.Element {
  const [text, setText] = useState("");
  const commit = (raw: string): void => {
    const t = raw.trim();
    if (!t) return;
    if (values.includes(t)) return;
    onChange([...values, t]);
    setText("");
  };
  return (
    <div className="forensics-input forensics-chip-input">
      {values.map((v, i) => (
        <span key={v + i} className="forensics-chip">
          {v}
          <button
            type="button"
            className="forensics-chip-remove"
            aria-label={`Remove ${v}`}
            onClick={() => onChange(values.filter((_, j) => j !== i))}
          >
            {"\u2715"}
          </button>
        </span>
      ))}
      <input
        type="text"
        className="forensics-chip-text"
        value={text}
        placeholder={placeholder}
        aria-label={placeholder ?? "Add chip"}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit(text);
          } else if (e.key === "Backspace" && text === "" && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
      />
    </div>
  );
}

/** Radio group across an enum. */
export function Radio<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}): JSX.Element {
  return (
    <div className="forensics-radio-group">
      {options.map((o) => (
        <label key={o.value}>
          <input type="radio" checked={value === o.value} onChange={() => onChange(o.value)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

export function FormBox({
  title,
  onCancel,
  onSubmit,
  submitLabel,
  submitting,
  error,
  children,
}: {
  title: string;
  onCancel: () => void;
  onSubmit: () => void;
  submitLabel: string;
  submitting?: boolean;
  error?: string | null;
  children: ReactNode;
}): JSX.Element {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: onCancel,
    initialFocusRef: closeRef,
    escapeDisabled: submitting,
  });
  return (
    <div className="forensics-modal-backdrop">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="forensics-modal"
      >
        <div className="forensics-modal-header">
          <span className="forensics-modal-dot" aria-hidden="true" />
          <span id={titleId} className="forensics-modal-title">{title}</span>
          <button
            ref={closeRef}
            type="button"
            className="forensics-modal-close"
            aria-label={`Close ${title}`}
            onClick={onCancel}
            disabled={submitting}
          >
            {"\u2715"}
          </button>
        </div>
        <div className="forensics-modal-body">{children}</div>
        {error ? <div className="forensics-modal-error" role="alert">{error}</div> : null}
        <div className="forensics-modal-actions">
          <CtlBtn label="cancel" tone="muted" onClick={onCancel} disabled={submitting} />
          <CtlBtn label={submitting ? "submitting\u2026" : submitLabel} tone="accent" onClick={onSubmit} disabled={submitting} />
        </div>
      </div>
    </div>
  );
}
