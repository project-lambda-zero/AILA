/** Controlled wizard fields built on the existing FieldSpec contract. These
 * are the shared typed, key/value, and chip controls used by guided flows. */

import { useState } from "react";
import type { CSSProperties, JSX, KeyboardEvent } from "react";

import type { FieldSpec } from "../pages/FieldForm";
import { fieldCol, helpText, inputStyle, labelStyle, selectStyle } from "./fields";

export interface KVRow {
  key: string;
  value: string;
}

export function kvRowsToObject(rows: KVRow[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key) result[key] = row.value;
  }
  return result;
}

export function FieldError({ fieldId, message }: { fieldId: string; message?: string }): JSX.Element | null {
  if (!message) return null;
  return (
    <span id={`${fieldId}-error`} style={{ fontSize: 14, lineHeight: 1.4, color: "var(--destructive)" }}>
      {message}
    </span>
  );
}

export function WizardFieldControl({
  id,
  field,
  value,
  onChange,
  error,
}: {
  id: string;
  field: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
}): JSX.Element {
  const describedBy = [field.help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    name: field.name,
    required: field.required,
    "aria-invalid": Boolean(error),
    "aria-describedby": describedBy,
  };

  let control: JSX.Element;
  if (field.type === "checkbox") {
    control = (
      <span style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 40, fontSize: 14, color: "var(--foreground)" }}>
        <input
          {...common}
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
          style={{ width: 24, height: 24, margin: 0, accentColor: "var(--accent)" }}
        />
        <span>Enabled</span>
      </span>
    );
  } else if (field.type === "select") {
    control = (
      <select {...common} value={value === undefined || value === null ? "" : String(value)} onChange={(event) => onChange(event.target.value)} style={selectStyle}>
        <option value="">Select…</option>
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  } else if (field.type === "number") {
    control = (
      <input
        {...common}
        type="number"
        min={field.min}
        max={field.max}
        step={field.step ?? "any"}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => {
          const raw = event.target.value;
          if (raw === "") {
            onChange(undefined);
            return;
          }
          const numberValue = field.step === 1 ? Number.parseInt(raw, 10) : Number(raw);
          onChange(Number.isFinite(numberValue) ? numberValue : raw);
        }}
        style={inputStyle}
      />
    );
  } else if (field.type === "textarea") {
    control = (
      <textarea
        {...common}
        rows={3}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
        style={{ ...inputStyle, minHeight: 88, resize: "vertical" }}
      />
    );
  } else {
    control = (
      <input
        {...common}
        type={field.type === "password" ? "password" : "text"}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
        style={inputStyle}
      />
    );
  }

  return (
    <div style={fieldCol}>
      <label htmlFor={id} style={labelStyle}>
        {field.label}{field.required ? " (required)" : ""}
      </label>
      {control}
      {field.help ? <span id={`${id}-help`} style={helpText}>{field.help}</span> : null}
      <FieldError fieldId={id} message={error} />
    </div>
  );
}

const removeButton: CSSProperties = {
  minWidth: 44,
  minHeight: 40,
  padding: "6px 12px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "transparent",
  color: "var(--foreground)",
  fontFamily: "inherit",
  fontSize: 14,
  cursor: "pointer",
  alignSelf: "end",
};

export function KeyValueEditor({
  rows,
  onChange,
  idPrefix,
  addLabel = "Add pair",
}: {
  rows: KVRow[];
  onChange: (rows: KVRow[]) => void;
  idPrefix: string;
  addLabel?: string;
}): JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      {rows.length === 0 ? <span style={helpText}>No entries. Add a pair only when the action needs it.</span> : null}
      {rows.map((row, index) => (
        <div key={index} style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 8, minWidth: 0, padding: 10, border: "1px solid var(--border)", borderRadius: 6 }}>
          <label htmlFor={`${idPrefix}-key-${index}`} style={{ ...fieldCol, flex: "1 1 180px", minWidth: "min(180px, 100%)" }}>
            <span style={labelStyle}>{`Key ${index + 1}`}</span>
            <input
              id={`${idPrefix}-key-${index}`}
              value={row.key}
              placeholder="Key"
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], key: event.target.value };
                onChange(next);
              }}
              style={inputStyle}
            />
          </label>
          <label htmlFor={`${idPrefix}-value-${index}`} style={{ ...fieldCol, flex: "1 1 180px", minWidth: "min(180px, 100%)" }}>
            <span style={labelStyle}>{`Value ${index + 1}`}</span>
            <input
              id={`${idPrefix}-value-${index}`}
              value={row.value}
              placeholder="Value"
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], value: event.target.value };
                onChange(next);
              }}
              style={inputStyle}
            />
          </label>
          <button type="button" style={removeButton} aria-label={`Remove pair ${index + 1}`} onClick={() => onChange(rows.filter((_, itemIndex) => itemIndex !== index))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" style={{ ...removeButton, alignSelf: "flex-start" }} onClick={() => onChange([...rows, { key: "", value: "" }])}>
        {addLabel}
      </button>
    </div>
  );
}

export function ChipInput({
  id,
  label,
  values,
  onChange,
  placeholder,
  help,
  validate,
  externalError,
}: {
  id: string;
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  help?: string;
  validate?: (value: string) => string | null;
  externalError?: string;
}): JSX.Element {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const commit = (): void => {
    const candidate = draft.trim();
    if (!candidate) return;
    const validationError = validate?.(candidate) ?? null;
    if (validationError) {
      setError(validationError);
      return;
    }
    onChange([...values, candidate]);
    setDraft("");
    setError(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && draft === "" && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  };

  const describedBy = [help ? `${id}-help` : "", error || externalError ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div style={fieldCol}>
      <label htmlFor={id} style={labelStyle}>{label}</label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <input
          id={id}
          value={draft}
          placeholder={placeholder}
          aria-invalid={Boolean(error || externalError)}
          aria-describedby={describedBy}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={commit}
          style={{ ...inputStyle, flex: "1 1 220px", minWidth: 0 }}
        />
        <button type="button" style={removeButton} onClick={commit}>Add</button>
      </div>
      {help ? <span id={`${id}-help`} style={helpText}>{help}</span> : null}
      <FieldError fieldId={id} message={error ?? externalError} />
      {values.length > 0 ? (
        <ul style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {values.map((value, index) => (
            <li key={`${value}-${index}`} style={{ maxWidth: "100%", display: "inline-flex", alignItems: "center", gap: 4, paddingLeft: 10, border: "1px solid var(--border)", borderRadius: 6, background: "var(--muted)", fontSize: 14, overflowWrap: "anywhere" }}>
              <span>{value}</span>
              <button
                type="button"
                aria-label={`Remove ${value}`}
                onClick={() => onChange(values.filter((_, itemIndex) => itemIndex !== index))}
                style={{ minWidth: 32, minHeight: 32, padding: 4, border: 0, background: "transparent", color: "var(--foreground)", fontSize: 14, cursor: "pointer" }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
