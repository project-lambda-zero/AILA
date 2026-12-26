/**
 * Typed inline form controls for the forensics project window: labelled
 * field wrapper, text/number/textarea inputs, select, checkbox, chip list,
 * radio group, and the modal FormBox with submit/cancel. Every numeric,
 * enum, text, and checkbox control lives here so forms compose without
 * ad-hoc styling.
 */
import type { ChangeEvent, JSX, KeyboardEvent, ReactNode } from "react";
import { createContext, useContext, useId, useState } from "react";

import { css } from "../../css";
import { Dialog } from "../../ui/Dialog";
import { CtlBtn, H } from "./panels";

interface FieldA11y {
  labelId: string;
  hintId?: string;
}

const FieldA11yContext = createContext<FieldA11y | null>(null);

function useFieldA11yProps(): { "aria-labelledby"?: string; "aria-describedby"?: string } {
  const field = useContext(FieldA11yContext);
  return {
    "aria-labelledby": field?.labelId,
    "aria-describedby": field?.hintId,
  };
}

const inputBase =
  "width:100%;box-sizing:border-box;min-height:32px;background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);padding:6px 8px;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.4;color:var(--text-primary);";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): JSX.Element {
  const labelId = useId();
  const hintId = useId();
  return (
    <FieldA11yContext.Provider value={{ labelId, hintId: hint ? hintId : undefined }}>
      <div style={css("display:flex;flex-direction:column;gap:6px;min-width:0;font-family:var(--font-sans,system-ui);")}>
        <span id={labelId} style={css("font-size:var(--text-body,0.875rem);font-weight:600;line-height:1.4;color:var(--text-primary);")}>
          {label}
        </span>
        {children}
        {hint ? (
          <span id={hintId} style={css("font-size:var(--text-meta,0.75rem);line-height:1.4;color:var(--text-muted);")}>{hint}</span>
        ) : null}
      </div>
    </FieldA11yContext.Provider>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  onEnter,
  readOnly,
}: {
  value: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  onEnter?: () => void;
  readOnly?: boolean;
}): JSX.Element {
  return (
    <input
      type="text"
      value={value}
      placeholder={placeholder}
      readOnly={readOnly}
      {...useFieldA11yProps()}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value)}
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
      style={css(inputBase)}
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
      {...useFieldA11yProps()}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n)) onChange(n);
      }}
      style={css(inputBase)}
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
      {...useFieldA11yProps()}
      onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
      style={css(inputBase + "resize:vertical;font-family:var(--font-mono);line-height:1.5;")}
    />
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T | "";
  onChange: (v: T | "") => void;
  options: { value: T | ""; label: string }[];
  ariaLabel?: string;
}): JSX.Element {
  return (
    <select
      value={value}
      aria-label={ariaLabel}
      {...useFieldA11yProps()}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value as T | "")}
      style={css(inputBase + "cursor:pointer;")}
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
    <label
      style={css(
        "display:inline-flex;align-items:center;gap:8px;min-height:32px;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);color:var(--text-primary);cursor:pointer;",
      )}
    >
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
    <div
      style={css(
        inputBase + "display:flex;flex-wrap:wrap;gap:5px;padding:5px 6px;min-height:32px;align-items:center;",
      )}
    >
      {values.map((v, i) => (
        <span
          key={v + i}
          style={css(
            "display:inline-flex;align-items:center;gap:5px;padding:1px 7px;border:1px solid var(--border-soft);border-radius:2px;font-size:var(--text-body,0.875rem);color:var(--text-primary);background:var(--surface-chrome);",
          )}
        >
          {v}
          <button
            type="button"
            aria-label={`Remove ${v}`}
            onClick={() => onChange(values.filter((_, j) => j !== i))}
            style={css("min-width:24px;min-height:24px;background:transparent;border:0;color:var(--text-muted);cursor:pointer;font-size:var(--text-body,0.875rem);line-height:1;")}
          >
            {"\u2715"}
          </button>
        </span>
      ))}
      <input
        type="text"
        value={text}
        placeholder={placeholder}
        aria-label={placeholder ?? "Add value"}
        {...useFieldA11yProps()}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit(text);
          } else if (e.key === "Backspace" && text === "" && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
        style={css(
          "flex:1;min-width:8rem;min-height:28px;border:0;background:transparent;color:var(--text-primary);font-family:var(--font-mono);font-size:var(--text-body,0.875rem);",
        )}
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
  const name = useId();
  return (
    <div role="radiogroup" {...useFieldA11yProps()} style={css("display:flex;flex-wrap:wrap;gap:12px;font-size:var(--text-body,0.875rem);color:var(--text-primary);")}>
      {options.map((o) => (
        <label key={o.value} style={css("display:inline-flex;align-items:center;gap:6px;cursor:pointer;")}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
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
  const formId = useId();
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      footer={
        <>
          <CtlBtn label="Cancel" tone="muted" onClick={onCancel} />
          <CtlBtn
            label={submitting ? "Submitting\u2026" : submitLabel}
            tone="accent"
            type="submit"
            form={formId}
            disabled={submitting}
          />
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!submitting) onSubmit();
        }}
        style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}
      >
        {children}
        {error ? (
          <div
            role="alert"
            style={css(
              `padding:10px 12px;border:1px solid ${H.danger};border-radius:var(--radius-md,3px);color:var(--text-primary);background:color-mix(in srgb,${H.danger} 12%,transparent);font-size:var(--text-body,0.875rem);line-height:1.5;overflow-wrap:anywhere;`,
            )}
          >
            {error}
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
